package mcp

import (
	"encoding/json"
	"errors"
	"fmt"
)

// JSON-RPC 2.0 error codes used by the server. The MCP specification reuses
// the standard set, so these constants are the only codes ever emitted.
const (
	codeParseError     = -32700
	codeInvalidRequest = -32600
	codeMethodNotFound = -32601
	codeInvalidParams  = -32602
	codeInternalError  = -32603
)

// jsonRPCVersion is the only protocol version this core speaks.
const jsonRPCVersion = "2.0"

// request is one JSON-RPC 2.0 request or notification.
type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

// isNotification reports whether the message must not be answered. A missing
// id is a notification; an explicit JSON null id is treated the same way
// because a null id is not a usable correlation token.
func (r *request) isNotification() bool {
	if len(r.ID) == 0 {
		return true
	}
	return string(r.ID) == "null"
}

// response is one JSON-RPC 2.0 response. Result is kept as raw JSON so an
// empty object result (ping) is emitted verbatim instead of being dropped by
// omitempty on an interface value.
type response struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

// rpcError is the JSON-RPC 2.0 error object.
type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

func (e *rpcError) Error() string { return fmt.Sprintf("%s (code %d)", e.Message, e.Code) }

// newRPCError builds an error object with a formatted message.
func newRPCError(code int, format string, args ...any) *rpcError {
	return &rpcError{Code: code, Message: fmt.Sprintf(format, args...)}
}

// paramsError marks a failure caused by the caller's parameters. tools/call
// turns it into a JSON-RPC -32602 response instead of an isError result, so
// argument-shape problems stay distinguishable from runtime failures.
type paramsError struct{ msg string }

func (e *paramsError) Error() string { return e.msg }

// invalidParams reports a parameter problem with a formatted message.
func invalidParams(format string, args ...any) error {
	return &paramsError{msg: fmt.Sprintf(format, args...)}
}

// asRPC converts the parameter problem into a -32602 protocol error.
func (e *paramsError) asRPC() *rpcError {
	return &rpcError{Code: codeInvalidParams, Message: e.msg}
}

// rpcErrorFor maps a handler error onto a protocol error: parameter problems
// become -32602 Invalid params, everything else is an internal error. Tool
// runtime failures never reach it (they become isError results instead).
func rpcErrorFor(err error) *rpcError {
	var pe *paramsError
	if errors.As(err, &pe) {
		return pe.asRPC()
	}
	return newRPCError(codeInternalError, "%v", err)
}

// nullID is the id member used by responses that cannot be correlated to a
// request (parse errors, invalid requests).
var nullID = json.RawMessage("null")

// marshalResponse encodes a response, falling back to a minimal internal error
// object if the result itself cannot be marshaled.
func marshalResponse(resp *response) []byte {
	b, err := json.Marshal(resp)
	if err != nil {
		fallback := &response{
			JSONRPC: jsonRPCVersion,
			ID:      resp.ID,
			Error:   newRPCError(codeInternalError, "failed to encode response: %v", err),
		}
		b, err = json.Marshal(fallback)
		if err != nil {
			return []byte(`{"jsonrpc":"2.0","id":null,"error":{"code":-32603,"message":"failed to encode response"}}`)
		}
	}
	return b
}

// errorResponse builds an error response for the given id.
func errorResponse(id json.RawMessage, err *rpcError) []byte {
	if len(id) == 0 {
		id = nullID
	}
	return marshalResponse(&response{JSONRPC: jsonRPCVersion, ID: id, Error: err})
}

// resultResponse builds a success response for the given id and result.
func resultResponse(id json.RawMessage, result any) []byte {
	raw, err := json.Marshal(result)
	if err != nil {
		return errorResponse(id, newRPCError(codeInternalError, "failed to encode result: %v", err))
	}
	return marshalResponse(&response{JSONRPC: jsonRPCVersion, ID: id, Result: raw})
}

// decodeParams unmarshals request params into dst. Absent or null params are
// treated as an empty object, which is what every parameterless method wants.
func decodeParams(raw json.RawMessage, dst any) error {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return invalidParams("invalid params: %v", err)
	}
	return nil
}
