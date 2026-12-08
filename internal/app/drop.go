package app

import (
	"fmt"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/workspace"
)

// PreviewDrop classifies paths with workspace.ClassifyDrop and updates the
// hover banner so hover preview and actual drop share one verdict (#310).
func (a *App) PreviewDrop(paths []string) workspace.DropDecision {
	dec := workspace.ClassifyDrop(paths)
	a.dropBannerSig.Set(DropBannerState{
		Visible:  true,
		HasPaths: true,
		Decision: dec,
	})
	return dec
}

// ClearDropBanner hides the drag-and-drop hover banner.
func (a *App) ClearDropBanner() {
	a.dropBannerSig.Set(DropBannerState{})
}

func (a *App) setOfferHover(offer transfer.Offer, over bool) {
	if !over {
		a.ClearDropBanner()
		return
	}
	// Preserve a path-classified preview if already active.
	if cur := a.dropBannerSig.Peek(); cur.Visible && cur.HasPaths {
		return
	}
	label := "不支持的拖放内容"
	if _, ok := offer.Preferred(transfer.FileList, transfer.URIList); ok {
		label = "松开以打开 Markdown 文档或插入图片"
	}
	a.dropBannerSig.Set(DropBannerState{
		Visible:      true,
		HasPaths:     false,
		PendingLabel: label,
	})
}

func (a *App) setFileHover(over bool) {
	if !over {
		a.ClearDropBanner()
		return
	}
	if cur := a.dropBannerSig.Peek(); cur.Visible && cur.HasPaths {
		return
	}
	a.dropBannerSig.Set(DropBannerState{
		Visible:      true,
		HasPaths:     false,
		PendingLabel: "松开以打开 Markdown 文档或插入图片",
	})
}

// HandleDrop processes dropped file paths through workspace.ClassifyDrop (#310).
func (a *App) HandleDrop(paths []string) workspace.DropDecision {
	a.ClearDropBanner()
	dec := workspace.ClassifyDrop(paths)
	switch dec.Action {
	case workspace.DropOpenMarkdown:
		for _, p := range dec.Paths {
			_, _ = a.OpenFile(p)
		}
	case workspace.DropInsertImage:
		id := a.tabs.ActiveID()
		if id == "" {
			id = a.NewTab().ID
		}
		for _, p := range dec.Paths {
			_ = a.InsertImageFromPath(id, p)
		}
	default:
		msg := dec.Reason
		if msg == "" {
			msg = "不支持拖放的文件类型"
		}
		a.showBanner("warning", msg)
	}
	return dec
}

func (a *App) attachDropZone(el ui.Element) {
	el.OnDataDragOver(func(offer transfer.Offer, over bool) {
		a.setOfferHover(offer, over)
	})
	el.OnDataDrop(transfer.DropOptions{
		Formats:    []transfer.Format{transfer.FileList, transfer.URIList},
		Operations: transfer.Copy,
	}, func(d transfer.Drop) {
		files, err := d.Data.Files()
		if err != nil {
			a.HandleDrop(nil)
			return
		}
		a.HandleDrop(files)
	})
	el.OnFileDragOver(func(over bool) {
		a.setFileHover(over)
	})
	el.OnFileDrop(func(files []string) {
		a.HandleDrop(files)
	})
}

func dropBannerText(st DropBannerState) string {
	if !st.HasPaths {
		return st.PendingLabel
	}
	switch st.Decision.Action {
	case workspace.DropOpenMarkdown:
		return fmt.Sprintf("松开以打开 %d 个 Markdown 文档", len(st.Decision.Paths))
	case workspace.DropInsertImage:
		return fmt.Sprintf("松开以插入 %d 张图片", len(st.Decision.Paths))
	default:
		if st.Decision.Reason != "" {
			return st.Decision.Reason
		}
		return "无法拖放当前文件"
	}
}

func (a *App) renderDropBanner() {
	ui.Show(func() bool { return a.dropBannerSig.Get().Visible }, func() {
		ui.Row().
			Label("拖放提示横幅").
			Style(s.Dynamic(func() s.Attr {
				th := a.theme()
				st := a.dropBannerSig.Get()
				bg := th.SurfaceBg
				border := th.Accent
				if st.HasPaths && st.Decision.Action == workspace.DropReject {
					bg = th.DangerBg
					border = th.Danger
				}
				return s.Of(
					s.Width(s.Fill),
					s.Padding(8, 14),
					s.Align(s.Center),
					s.Justify(s.Center),
					s.Background(bg),
					s.BorderWidth(0, 0, 2, 0),
					s.BorderColor(border),
					s.NoShrink(true),
				)
			})).
			Children(func() {
				ui.Text(func() string {
					return dropBannerText(a.dropBannerSig.Get())
				}).
					Style(s.Dynamic(func() s.Attr {
						th := a.theme()
						st := a.dropBannerSig.Get()
						col := th.Accent
						if st.HasPaths && st.Decision.Action == workspace.DropReject {
							col = th.Danger
						}
						return s.Of(s.FontSize(13), s.FontWeight(s.Medium), s.TextColor(col))
					}))
			})
	})
}
