package board

import "golang.org/x/sys/unix"

// clone is one clonefile(2), which takes a whole directory tree in a single call.
func clone(from, to string) bool {
	return unix.Clonefile(from, to, 0) == nil
}
