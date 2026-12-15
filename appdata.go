package main

import (
	"os"
	"path/filepath"
)

// appDir is the folder under AppData where 병무청 keeps its files.
func appDir() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return appDirIn(dir)
}

// appDirIn is <base>/mma. Earlier versions used <base>/gnar: that folder is
// moved over once, so nothing the user saved is lost. If both exist the new
// one wins and the old one is left alone.
func appDirIn(base string) string {
	dir, old := filepath.Join(base, "mma"), filepath.Join(base, "gnar")
	if _, err := os.Stat(dir); err == nil {
		return dir
	}
	if _, err := os.Stat(old); err == nil && os.Rename(old, dir) != nil {
		return old // could not move it (in use?): keep working in place
	}
	return dir
}
