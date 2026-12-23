package linear

import (
	"fmt"
	"unsafe"

	"github.com/ebitengine/purego"
)

const (
	errSecItemNotFound  = -25300
	errSecDuplicateItem = -25299
	utf8Encoding        = 0x08000100
)

// The keychain is locked, or reading the item would mean asking the user.
var keychainUnavailable = map[int32]bool{-25308: true, -25291: true, -25294: true, -25293: true}

type secFuncs struct {
	cfString     func(alloc uintptr, text string, encoding uint32) uintptr
	cfData       func(alloc uintptr, bytes *byte, length int) uintptr
	cfDataLength func(data uintptr) int
	cfDataBytes  func(data uintptr) uintptr
	cfDictionary func(alloc uintptr, keys, values *uintptr, count int, keyCallBacks, valueCallBacks uintptr) uintptr
	cfRelease    func(ref uintptr)
	add          func(attributes, result uintptr) int32
	copy         func(query uintptr, result *uintptr) int32
	update       func(query, attributes uintptr) int32
	remove       func(query uintptr) int32

	k              map[string]uintptr
	yes            uintptr
	keyCB, valueCB uintptr
}

// macKeychain is generic passwords in the login keychain, through
// Security.framework without cgo. A read whose ACL would put up a dialog fails
// instead: launchd starts ouid when nobody may be there to answer.
func macKeychain(service string) keychain {
	f, err := loadSecurity()
	if err != nil {
		return nil
	}
	return &macItems{f: f, service: service}
}

func loadSecurity() (f *secFuncs, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%v", r)
		}
	}()
	cf, err := purego.Dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		return nil, err
	}
	sec, err := purego.Dlopen("/System/Library/Frameworks/Security.framework/Security", purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		return nil, err
	}
	f = &secFuncs{k: map[string]uintptr{}}
	purego.RegisterLibFunc(&f.cfString, cf, "CFStringCreateWithCString")
	purego.RegisterLibFunc(&f.cfData, cf, "CFDataCreate")
	purego.RegisterLibFunc(&f.cfDataLength, cf, "CFDataGetLength")
	purego.RegisterLibFunc(&f.cfDataBytes, cf, "CFDataGetBytePtr")
	purego.RegisterLibFunc(&f.cfDictionary, cf, "CFDictionaryCreate")
	purego.RegisterLibFunc(&f.cfRelease, cf, "CFRelease")
	purego.RegisterLibFunc(&f.add, sec, "SecItemAdd")
	purego.RegisterLibFunc(&f.copy, sec, "SecItemCopyMatching")
	purego.RegisterLibFunc(&f.update, sec, "SecItemUpdate")
	purego.RegisterLibFunc(&f.remove, sec, "SecItemDelete")
	var setInteraction func(allowed bool) int32
	purego.RegisterLibFunc(&setInteraction, sec, "SecKeychainSetUserInteractionAllowed")
	// Process-wide: kSecUseAuthenticationUI covers an item's own prompt, this a locked or missing keychain's.
	setInteraction(false)

	constant := func(lib uintptr, name string) (uintptr, error) {
		addr, err := purego.Dlsym(lib, name)
		if err != nil {
			return 0, err
		}
		return **(**uintptr)(unsafe.Pointer(&addr)), nil
	}
	for _, name := range []string{"kSecClass", "kSecClassGenericPassword", "kSecAttrService", "kSecAttrAccount",
		"kSecValueData", "kSecReturnData", "kSecMatchLimit", "kSecMatchLimitOne", "kSecUseAuthenticationUI",
		"kSecUseAuthenticationUIFail"} {
		if f.k[name], err = constant(sec, name); err != nil {
			return nil, err
		}
	}
	if f.yes, err = constant(cf, "kCFBooleanTrue"); err != nil {
		return nil, err
	}
	if f.keyCB, err = purego.Dlsym(cf, "kCFTypeDictionaryKeyCallBacks"); err != nil {
		return nil, err
	}
	if f.valueCB, err = purego.Dlsym(cf, "kCFTypeDictionaryValueCallBacks"); err != nil {
		return nil, err
	}
	return f, nil
}

type macItems struct {
	f       *secFuncs
	service string
}

func (m *macItems) dictionary(entries [][2]uintptr) uintptr {
	keys := make([]uintptr, len(entries))
	values := make([]uintptr, len(entries))
	for i, e := range entries {
		keys[i], values[i] = e[0], e[1]
	}
	return m.f.cfDictionary(0, &keys[0], &values[0], len(entries), m.f.keyCB, m.f.valueCB)
}

func (m *macItems) withQuery(account string, extra [][2]uintptr, run func(query uintptr) int32) int32 {
	f := m.f
	service, acct := f.cfString(0, m.service, utf8Encoding), f.cfString(0, account, utf8Encoding)
	query := m.dictionary(append([][2]uintptr{
		{f.k["kSecClass"], f.k["kSecClassGenericPassword"]},
		{f.k["kSecAttrService"], service},
		{f.k["kSecAttrAccount"], acct},
		{f.k["kSecUseAuthenticationUI"], f.k["kSecUseAuthenticationUIFail"]},
	}, extra...))
	defer func() {
		f.cfRelease(query)
		f.cfRelease(acct)
		f.cfRelease(service)
	}()
	return run(query)
}

func check(status int32) error {
	if status == 0 {
		return nil
	}
	if keychainUnavailable[status] {
		return errKeychainUnavailable
	}
	return fmt.Errorf("Keychain call failed (OSStatus %d)", status)
}

func (m *macItems) data(secret string) uintptr {
	b := []byte(secret)
	if len(b) == 0 {
		return m.f.cfData(0, nil, 0)
	}
	return m.f.cfData(0, &b[0], len(b))
}

func (m *macItems) read(account string) (string, error) {
	f := m.f
	var out string
	var result uintptr
	status := m.withQuery(account, [][2]uintptr{{f.k["kSecReturnData"], f.yes}, {f.k["kSecMatchLimit"], f.k["kSecMatchLimitOne"]}},
		func(q uintptr) int32 { return f.copy(q, &result) })
	if status == errSecItemNotFound {
		return "", nil
	}
	if err := check(status); err != nil {
		return "", err
	}
	defer f.cfRelease(result)
	n := f.cfDataLength(result)
	if n > 0 {
		ptr := f.cfDataBytes(result)
		out = string(unsafe.Slice(*(**byte)(unsafe.Pointer(&ptr)), n))
	}
	return out, nil
}

func (m *macItems) write(account, secret string) error {
	f := m.f
	data := m.data(secret)
	defer f.cfRelease(data)
	added := m.withQuery(account, [][2]uintptr{{f.k["kSecValueData"], data}}, func(q uintptr) int32 { return f.add(q, 0) })
	if added != errSecDuplicateItem {
		return check(added)
	}
	changes := m.dictionary([][2]uintptr{{f.k["kSecValueData"], data}})
	defer f.cfRelease(changes)
	return check(m.withQuery(account, nil, func(q uintptr) int32 { return f.update(q, changes) }))
}

func (m *macItems) remove(account string) error {
	status := m.withQuery(account, nil, func(q uintptr) int32 { return m.f.remove(q) })
	if status == errSecItemNotFound {
		return nil
	}
	return check(status)
}
