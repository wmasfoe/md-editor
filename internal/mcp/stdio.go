package mcp

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
)

// stdioReadBufferSize is the bufio.Reader buffer. A line longer than this is
// accumulated across several reads instead of failing, which is why
// bufio.Scanner (64 KB token limit) is not used here.
const stdioReadBufferSize = 256 << 10

// maxStdioLineBytes bounds one NDJSON message so a hostile peer cannot make the
// server allocate without limit. 64 MB is eight times the largest document the
// editor supports.
const maxStdioLineBytes = 64 << 20

// errLineTooLong reports a single NDJSON line above maxStdioLineBytes.
var errLineTooLong = errors.New("mcp stdio: request line too long")

// readResult is one line, one oversized-line marker, or a terminal read error
// produced by the reader goroutine.
type readResult struct {
	line    []byte
	err     error
	tooLong bool
}

// ServeStdio serves MCP over newline-delimited JSON: one JSON-RPC message per
// line on r, one response line per non-notification request on w.
//
// It returns nil on io.EOF and on context cancellation (a graceful stop), and
// an error only when the reader or writer itself fails. Large messages are
// supported: lines are accumulated across reads rather than read with
// bufio.Scanner's 64 KB limit.
//
// Cancellation stops the response loop immediately; the internal reader
// goroutine then ends with the next read, so callers that keep r open across
// cancellation should close it themselves.
func (s *Server) ServeStdio(ctx context.Context, r io.Reader, w io.Writer) error {
	if r == nil {
		return errors.New("mcp stdio: nil reader")
	}
	if w == nil {
		return errors.New("mcp stdio: nil writer")
	}
	if ctx == nil {
		ctx = context.Background()
	}

	lines := make(chan readResult)
	go readLines(ctx, r, lines)

	for {
		select {
		case <-ctx.Done():
			return nil
		case res, ok := <-lines:
			if !ok {
				return nil
			}
			switch {
			case res.tooLong:
				msg := fmt.Sprintf("request exceeds the %d byte limit", maxStdioLineBytes)
				if err := s.writeStdioParseError(w, msg); err != nil {
					return err
				}
			case res.err != nil:
				if errors.Is(res.err, io.EOF) {
					return nil
				}
				return res.err
			default:
				if err := s.handleStdioLine(ctx, res.line, w); err != nil {
					return err
				}
			}
		}
	}
}

// readLines pumps newline-delimited lines from r into out until EOF, a read
// error, or context cancellation.
func readLines(ctx context.Context, r io.Reader, out chan<- readResult) {
	defer close(out)
	br := bufio.NewReaderSize(r, stdioReadBufferSize)
	for {
		line, err := readLine(br, maxStdioLineBytes)
		if errors.Is(err, errLineTooLong) {
			// Drop the rest of the oversized line, then let the server answer
			// with a parse error so the client learns why nothing happened.
			discardLine(br)
			if !sendResult(ctx, out, readResult{tooLong: true}) {
				return
			}
			continue
		}
		if len(line) > 0 && !sendResult(ctx, out, readResult{line: line}) {
			return
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				sendResult(ctx, out, readResult{err: err})
			}
			return
		}
	}
}

// sendResult delivers res unless the context is done.
func sendResult(ctx context.Context, out chan<- readResult, res readResult) bool {
	select {
	case out <- res:
		return true
	case <-ctx.Done():
		return false
	}
}

// readLine reads one newline-terminated line, accumulating chunks so the line
// may exceed the bufio buffer. The returned slice is a copy owned by the caller.
func readLine(br *bufio.Reader, max int) ([]byte, error) {
	var line []byte
	for {
		chunk, err := br.ReadSlice('\n')
		if len(line) == 0 && err == nil {
			// Fast path: the whole line was already buffered.
			if len(chunk) > max {
				return nil, errLineTooLong
			}
			return append([]byte(nil), chunk...), nil
		}
		line = append(line, chunk...)
		if len(line) > max {
			return nil, errLineTooLong
		}
		switch {
		case errors.Is(err, bufio.ErrBufferFull):
			continue
		case err != nil:
			return line, err
		default:
			return line, nil
		}
	}
}

// discardLine reads and drops bytes up to and including the next newline.
func discardLine(br *bufio.Reader) {
	for {
		if _, err := br.ReadSlice('\n'); !errors.Is(err, bufio.ErrBufferFull) {
			return
		}
	}
}

// handleStdioLine answers one line. Blank lines are skipped; notifications
// produce no output at all.
func (s *Server) handleStdioLine(ctx context.Context, line []byte, w io.Writer) error {
	msg := bytes.TrimSpace(line)
	if len(msg) == 0 {
		return nil
	}
	resp := s.HandleMessage(ctx, msg)
	if resp == nil {
		return nil
	}
	if err := writeLine(w, resp); err != nil {
		return err
	}
	return nil
}

// writeStdioParseError answers an unprocessable line (an oversized message).
func (s *Server) writeStdioParseError(w io.Writer, message string) error {
	resp := errorResponse(nullID, newRPCError(codeParseError, "Parse error: %s", message))
	return writeLine(w, resp)
}

// writeLine writes one response followed by a newline.
func writeLine(w io.Writer, resp []byte) error {
	out := make([]byte, 0, len(resp)+1)
	out = append(out, resp...)
	out = append(out, '\n')
	if _, err := w.Write(out); err != nil {
		return fmt.Errorf("mcp stdio: write response: %w", err)
	}
	return nil
}
