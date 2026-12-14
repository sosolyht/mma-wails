package main

import (
	"errors"
	"testing"
)

func TestQuitGoesAheadOnlyOnYes(t *testing.T) {
	for _, tc := range []struct {
		answer  string
		err     error
		prevent bool
	}{
		{"Yes", nil, false},
		{"No", nil, true},
		{"", nil, true},                      // dialog closed without an answer
		{"", errors.New("no dialog"), false}, // never trap the user in the app
	} {
		got := keepOpen(func() (string, error) { return tc.answer, tc.err })
		if got != tc.prevent {
			t.Errorf("%q %v: keepOpen = %v", tc.answer, tc.err, got)
		}
	}
}
