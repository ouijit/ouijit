//go:build !darwin

package linear

func macKeychain(string) keychain { return nil }
