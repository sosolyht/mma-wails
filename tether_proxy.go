package main

import (
	"io"
	"net"
	"net/http"
	"time"
)

type localProxy struct {
	ln      net.Listener
	srv     *http.Server
	ifIndex int
}

func startLocalProxy(ifIndex int) (*localProxy, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	p := &localProxy{ln: ln, ifIndex: ifIndex}
	dialer := &net.Dialer{Timeout: 20 * time.Second, Control: bindControl(ifIndex)}
	transport := &http.Transport{
		Proxy:       nil,
		DialContext: dialer.DialContext,
	}
	p.srv = &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodConnect {
			p.connect(w, r, dialer)
			return
		}
		p.forward(w, r, transport)
	})}
	go p.srv.Serve(ln)
	return p, nil
}

func (p *localProxy) Addr() string { return p.ln.Addr().String() }

func (p *localProxy) URL() string { return "http://" + p.Addr() }

func (p *localProxy) Close() {
	if p == nil {
		return
	}
	_ = p.srv.Close()
	_ = p.ln.Close()
}

func (p *localProxy) connect(w http.ResponseWriter, r *http.Request, dialer *net.Dialer) {
	dest, err := dialer.Dial("tcp", r.Host)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		dest.Close()
		http.Error(w, "hijack", http.StatusInternalServerError)
		return
	}
	conn, _, err := hj.Hijack()
	if err != nil {
		dest.Close()
		return
	}
	_, _ = conn.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n"))
	go tunnel(dest, conn)
	tunnel(conn, dest)
}

func (p *localProxy) forward(w http.ResponseWriter, r *http.Request, transport *http.Transport) {
	out := r.Clone(r.Context())
	out.RequestURI = ""
	if out.URL.Scheme == "" {
		out.URL.Scheme = "http"
		out.URL.Host = r.Host
	}
	removeHop(out.Header)
	res, err := transport.RoundTrip(out)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	defer res.Body.Close()
	removeHop(res.Header)
	for k, vs := range res.Header {
		for _, v := range vs {
			w.Header().Add(k, v)
		}
	}
	w.WriteHeader(res.StatusCode)
	_, _ = io.Copy(w, res.Body)
}

func tunnel(dst, src net.Conn) {
	defer dst.Close()
	defer src.Close()
	_, _ = io.Copy(dst, src)
}

func removeHop(h http.Header) {
	for _, k := range []string{"Connection", "Proxy-Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization", "Te", "Trailers", "Transfer-Encoding", "Upgrade"} {
		h.Del(k)
	}
}
