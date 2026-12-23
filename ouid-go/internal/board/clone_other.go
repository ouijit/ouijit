//go:build !darwin

package board

func clone(from, to string) bool { return false }
