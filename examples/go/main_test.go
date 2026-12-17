package main

import (
	"net/http/httptest"
	"testing"
)

func TestHandler(t *testing.T) {
	rec := httptest.NewRecorder()
	handler(rec, httptest.NewRequest("GET", "/", nil))
	if rec.Body.String() != "ok\n" {
		t.Fatalf("got %q", rec.Body.String())
	}
}
