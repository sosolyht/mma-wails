package main

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gorilla/websocket"
)

const uuidA = "be51f1da93c44c74a52e0987b196c747"

func TestStoreRemembersStoppedProfiles(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sub", "state.json")
	s := openStore(path)
	s.merge([]Profile{{UUID: uuidA, Name: "naver_test", Running: true}})

	got := openStore(path).merge(nil)
	want := Profile{UUID: uuidA, Name: "naver_test"}
	if len(got) != 1 || got[0] != want {
		t.Fatalf("got %+v", got)
	}
}

func TestStoreKeepsNameWhenTitleIsUnavailable(t *testing.T) {
	s := openStore(filepath.Join(t.TempDir(), "state.json"))
	s.merge([]Profile{{UUID: uuidA, Name: "naver_test", Running: true}})
	// headless: no window, so the client only has the short uuid
	got := s.merge([]Profile{{UUID: uuidA, Name: uuidA[:8], Running: true}})
	if len(got) != 1 || got[0].Name != "naver_test" || !got[0].Running {
		t.Fatalf("got %+v", got)
	}
}

func TestStoreSkipsOneTimeProfiles(t *testing.T) {
	s := openStore(filepath.Join(t.TempDir(), "state.json"))
	s.merge([]Profile{{UUID: uuidA, Name: "tmp", Running: true, oneTime: true}})
	if got := s.merge(nil); len(got) != 0 {
		t.Fatalf("got %+v", got)
	}
}

func TestStoreListsRunningFirstThenStoppedByName(t *testing.T) {
	s := openStore(filepath.Join(t.TempDir(), "state.json"))
	s.merge([]Profile{{UUID: "c", Name: "charlie"}, {UUID: "b", Name: "bravo"}, {UUID: "a", Name: "alpha"}})
	got := s.merge([]Profile{{UUID: "c", Name: "charlie", Running: true}})
	names := got[0].Name + " " + got[1].Name + " " + got[2].Name
	if names != "charlie alpha bravo" {
		t.Fatal(names)
	}
}

func TestStoreSavesStartMode(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	if openStore(path).headless() {
		t.Fatal("default must be a normal window")
	}
	if err := openStore(path).setHeadless(true); err != nil {
		t.Fatal(err)
	}
	if !openStore(path).headless() {
		t.Fatal("not saved")
	}
}

func TestStartAsksForDebugPortInTheChosenMode(t *testing.T) {
	var path string
	var body map[string]any
	local := server(t, func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.Path
		json.NewDecoder(r.Body).Decode(&body)
		w.Write([]byte(`{"state":"STARTED"}`))
	})
	if err := newOctoClient(local, "", "").Start(context.Background(), uuidA, true); err != nil {
		t.Fatal(err)
	}
	if path != "/api/profiles/start" || body["uuid"] != uuidA || body["headless"] != true || body["debug_port"] != true {
		t.Fatalf("%s %v", path, body)
	}
}

func TestStopAndErrorMessage(t *testing.T) {
	local := server(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/profiles/stop" {
			t.Error(r.URL.Path)
		}
		w.WriteHeader(http.StatusBadRequest)
		w.Write([]byte(`{"msg":"Profile is not running"}`))
	})
	err := newOctoClient(local, "", "").Stop(context.Background(), uuidA)
	if err == nil || !strings.Contains(err.Error(), "Profile is not running") {
		t.Fatal(err)
	}
}

func TestScreenshotUsesTheDebugPortOfTheRunningProfile(t *testing.T) {
	var cdp string
	cdp = server(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/json/list" {
			ws := "ws" + strings.TrimPrefix(cdp, "http") + "/page"
			json.NewEncoder(w).Encode([]map[string]string{
				{"type": "service_worker", "webSocketDebuggerUrl": "ws://nowhere"},
				{"type": "page", "webSocketDebuggerUrl": ws},
			})
			return
		}
		conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		var call struct {
			ID     int    `json:"id"`
			Method string `json:"method"`
		}
		conn.ReadJSON(&call)
		if call.Method != "Page.captureScreenshot" {
			t.Error(call.Method)
		}
		conn.WriteJSON(map[string]any{"method": "Some.event"})
		conn.WriteJSON(map[string]any{"id": call.ID, "result": map[string]string{"data": "QUJD"}})
	})
	port := cdp[strings.LastIndex(cdp, ":")+1:]
	local := server(t, reply(`[{"uuid":"`+uuidA+`","state":"STARTED","debug_port":"`+port+`"}]`))
	c := newOctoClient(local, "", "")

	if got := list(t, c); !got[0].Preview {
		t.Fatalf("got %+v", got)
	}
	got, err := c.Screenshot(context.Background(), uuidA)
	if err != nil || got != "data:image/jpeg;base64,QUJD" {
		t.Fatal(got, err)
	}
}

func TestScreenshotWithoutDebugPort(t *testing.T) {
	c := newOctoClient(server(t, reply(oneActive)), "", "")
	if got := list(t, c); got[0].Preview {
		t.Fatalf("got %+v", got)
	}
	if _, err := c.Screenshot(context.Background(), uuidA); err == nil {
		t.Fatal("want error")
	}
}
