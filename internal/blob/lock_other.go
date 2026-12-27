//go:build !darwin && !linux && !freebsd && !openbsd && !netbsd && !dragonfly

package blob

import "os"

func lock(f *os.File) error { return os.ErrInvalid }
