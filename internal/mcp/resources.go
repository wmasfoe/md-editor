package mcp

import (
	"context"
	"encoding/json"
	"strings"
)

// Resource URIs exposed when a live Inkpoint instance is attached.
const (
	ResourceActiveDocument = "inkpoint://active-document"
	ResourceOpenTabs       = "inkpoint://open-tabs"
)

// resource is one entry of the resources/list result.
type resource struct {
	URI         string `json:"uri"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	MimeType    string `json:"mimeType,omitempty"`
}

// buildResources returns the resources available for this configuration. A
// headless server (Docs == nil) exposes none, which is advertised as [].
func (s *Server) buildResources() []resource {
	if s.cfg.Docs == nil {
		return nil
	}
	return []resource{
		{
			URI:         ResourceActiveDocument,
			Name:        "Active document",
			Description: "Markdown of the document focused in the running Inkpoint app.",
			MimeType:    "text/markdown",
		},
		{
			URI:         ResourceOpenTabs,
			Name:        "Open tabs",
			Description: "JSON array of the tabs open in the running Inkpoint app.",
			MimeType:    "application/json",
		},
	}
}

// resourcesListResult is the resources/list payload.
type resourcesListResult struct {
	Resources []resource `json:"resources"`
}

// handleResourcesList advertises the resources (an empty array when headless).
func (s *Server) handleResourcesList() any {
	out := resourcesListResult{Resources: make([]resource, 0, len(s.resources))}
	out.Resources = append(out.Resources, s.resources...)
	return out
}

// resourceContent is one entry of the resources/read contents array.
type resourceContent struct {
	URI      string `json:"uri"`
	MimeType string `json:"mimeType,omitempty"`
	Text     string `json:"text"`
}

// resourcesReadResult is the resources/read payload.
type resourcesReadResult struct {
	Contents []resourceContent `json:"contents"`
}

// handleResourcesRead reads one of the advertised resources.
func (s *Server) handleResourcesRead(ctx context.Context, raw json.RawMessage) (any, *rpcError) {
	var params struct {
		URI string `json:"uri"`
	}
	if err := decodeParams(raw, &params); err != nil {
		return nil, rpcErrorFor(err)
	}
	uri := strings.TrimSpace(params.URI)
	if uri == "" {
		return nil, newRPCError(codeInvalidParams, "Invalid params: missing resource uri")
	}
	if s.cfg.Docs == nil {
		return nil, newRPCError(codeInvalidParams, "resource unavailable: %s (this server runs headless; pass markdown or input_path to the tools)", uri)
	}

	switch uri {
	case ResourceActiveDocument:
		doc, err := s.cfg.Docs.ActiveDocument(ctx)
		if err != nil {
			return nil, newRPCError(codeInternalError, "read active document: %v", err)
		}
		if doc == nil {
			return nil, newRPCError(codeInvalidParams, "resource unavailable: %s (no active document)", uri)
		}
		return resourcesReadResult{Contents: []resourceContent{{URI: uri, MimeType: "text/markdown", Text: doc.Markdown}}}, nil
	case ResourceOpenTabs:
		tabs, err := s.cfg.Docs.ListOpenTabs(ctx)
		if err != nil {
			return nil, newRPCError(codeInternalError, "list open tabs: %v", err)
		}
		if tabs == nil {
			tabs = []OpenTabInfo{}
		}
		return resourcesReadResult{Contents: []resourceContent{{URI: uri, MimeType: "application/json", Text: mustJSON(tabs)}}}, nil
	default:
		return nil, newRPCError(codeInvalidParams, "resource not found: %s", uri)
	}
}
