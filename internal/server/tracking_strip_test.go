package server

import (
	"encoding/base64"
	"net/url"
	"strings"
	"testing"
)

func TestStripTrackingParamsPreservesOrderAndEncoding(t *testing.T) {
	raw := "https://shop.example.com/Callback?z=last&utm_source=newsletter&name=Alice%20Smith+Jr&fbclid=IwAR123&a=first&mkt_tok=tok999#section-2"
	got := StripTrackingParamsPreservingOrder(raw)
	want := "https://shop.example.com/Callback?z=last&name=Alice%20Smith+Jr&a=first#section-2"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}

	onlyTrackers := "https://blog.example.com/post?utm_medium=email&gclid=abc&msclkid=def#top"
	if gotOnly := StripTrackingParamsPreservingOrder(onlyTrackers); gotOnly != "https://blog.example.com/post#top" {
		t.Fatalf("expected clean base+fragment when all params stripped, got %q", gotOnly)
	}
}

func TestStripTrackingParamsExemptsPresignedCloudURLs(t *testing.T) {
	cases := []string{
		"https://my-bucket.s3.amazonaws.com/invoice.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&utm_source=keep_exact_string&X-Amz-Credential=AKIA%2F20261221&X-Amz-Signature=deadbeef1234",
		"https://storage.googleapis.com/bucket/report.csv?GoogleAccessId=svc%40proj.iam.gserviceaccount.com&Expires=1890000000&Signature=AbCdEf%3D%3D&fbclid=must_not_strip",
		"https://acct.blob.core.windows.net/files/doc.zip?sv=2022-11-02&sr=b&sp=r&se=2027-01-01T00:00:00Z&sig=xyz123&utm_campaign=raw",
		"https://auth.example.com/magic?token=one-time-secret&utm_source=transactional",
	}
	for _, tc := range cases {
		if got := StripTrackingParamsPreservingOrder(tc); got != tc {
			t.Fatalf("presigned/auth URL must remain byte-for-byte identical:\ngot:  %s\nwant: %s", got, tc)
		}
	}
}

func TestRedirectSignerStripsTrackingBeforeSigning(t *testing.T) {
	signer := NewRedirectSigner()
	signedPath := signer.SignURL("https://example.org/welcome?ref=keep&utm_source=edm&gclid=111&order=2")
	if !strings.HasPrefix(signedPath, "/api/host/redirect?") {
		t.Fatalf("unexpected signed path: %q", signedPath)
	}
	u, err := url.Parse(signedPath)
	if err != nil {
		t.Fatal(err)
	}
	target, ok := signer.VerifyQuery(u.Query().Get("u"), u.Query().Get("sig"))
	if !ok {
		t.Fatalf("VerifyQuery failed for %q", signedPath)
	}
	if target != "https://example.org/welcome?ref=keep&order=2" {
		t.Fatalf("expected stripped order-preserving target, got %q", target)
	}
	rawDecoded, _ := base64.RawURLEncoding.DecodeString(u.Query().Get("u"))
	if strings.Contains(string(rawDecoded), "utm_source") || strings.Contains(string(rawDecoded), "gclid") {
		t.Fatalf("encoded payload still contains tracking params: %q", string(rawDecoded))
	}
}
