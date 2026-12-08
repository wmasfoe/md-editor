package workspace

import (
	"fmt"
	"path/filepath"
	"strings"
)

// DropAction is the outcome of classifying a drag-and-drop payload.
type DropAction uint8

const (
	// DropReject means the payload must not be acted upon.
	DropReject DropAction = iota
	// DropOpenMarkdown means every dropped file is a Markdown document.
	DropOpenMarkdown
	// DropInsertImage means every dropped file is an image to embed.
	DropInsertImage
)

// String renders the action for logs and tests.
func (a DropAction) String() string {
	switch a {
	case DropOpenMarkdown:
		return "open-markdown"
	case DropInsertImage:
		return "insert-image"
	default:
		return "reject"
	}
}

// imageExtensions are the image formats accepted for insertion.
// Matching is case-insensitive.
var imageExtensions = map[string]bool{
	".png":  true,
	".jpg":  true,
	".jpeg": true,
	".gif":  true,
	".webp": true,
	".svg":  true,
	".bmp":  true,
	".avif": true,
}

// IsImageFile reports whether path has an accepted image extension.
func IsImageFile(path string) bool {
	return imageExtensions[strings.ToLower(filepath.Ext(strings.TrimSpace(path)))]
}

// DropDecision is the single source of truth shared by the hover banner and the
// actual drop handler (#310): both must reach identical verdicts.
type DropDecision struct {
	Action   DropAction `json:"action"`
	Paths    []string   `json:"paths,omitempty"`
	Rejected []string   `json:"rejected,omitempty"`
	Reason   string     `json:"reason,omitempty"`
}

// ClassifyDrop classifies a drop payload.
//
//	empty payload                -> DropReject
//	all Markdown                 -> DropOpenMarkdown
//	all images                   -> DropInsertImage
//	mixed Markdown + images      -> DropReject
//	any unsupported extension    -> DropReject
//
// On DropReject every input path is reported in Rejected.
func ClassifyDrop(paths []string) DropDecision {
	cleaned := make([]string, 0, len(paths))
	for _, path := range paths {
		if strings.TrimSpace(path) == "" {
			continue
		}
		cleaned = append(cleaned, path)
	}
	if len(cleaned) == 0 {
		return DropDecision{
			Action: DropReject,
			Reason: "拖入的文件列表为空",
		}
	}

	markdown := make([]string, 0, len(cleaned))
	images := make([]string, 0, len(cleaned))
	unsupported := make([]string, 0, len(cleaned))
	for _, path := range cleaned {
		switch {
		case IsMarkdownFile(path):
			markdown = append(markdown, path)
		case IsImageFile(path):
			images = append(images, path)
		default:
			unsupported = append(unsupported, path)
		}
	}

	switch {
	case len(unsupported) > 0:
		return DropDecision{
			Action:   DropReject,
			Rejected: append([]string(nil), cleaned...),
			Reason:   fmt.Sprintf("包含不支持的文件类型：%s", joinNames(unsupported)),
		}
	case len(markdown) > 0 && len(images) > 0:
		return DropDecision{
			Action:   DropReject,
			Rejected: append([]string(nil), cleaned...),
			Reason:   "不能同时拖入 Markdown 文档与图片：请分两次拖放",
		}
	case len(markdown) > 0:
		return DropDecision{Action: DropOpenMarkdown, Paths: markdown}
	case len(images) > 0:
		return DropDecision{Action: DropInsertImage, Paths: images}
	default:
		return DropDecision{
			Action:   DropReject,
			Rejected: append([]string(nil), cleaned...),
			Reason:   "没有可打开或可插入的文件",
		}
	}
}

func joinNames(paths []string) string {
	names := make([]string, len(paths))
	for i, path := range paths {
		names[i] = filepath.Base(path)
	}
	return strings.Join(names, "、")
}
