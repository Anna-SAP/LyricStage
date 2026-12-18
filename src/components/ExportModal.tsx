import { Download, Loader2, X, CheckCircle2, AlertCircle } from 'lucide-react';
import type { AudioExportResult } from '../export/audioMp3Exporter';
import type { VideoExportResult } from '../export/videoExporter';

interface ExportModalProps {
  open: boolean;
  isExporting: boolean;
  progress: number;
  stageLabel: string;
  aspect: '16:9' | '9:16';
  result: VideoExportResult | null;
  audioResult?: AudioExportResult | null;
  error: string | null;
  onChangeAspect: (aspect: '16:9' | '9:16') => void;
  onStartExport: () => void;
  onCancelExport: () => void;
  onDownloadResult: () => void;
  onClose: () => void;
}

export function ExportModal({
  open,
  isExporting,
  progress,
  stageLabel,
  aspect,
  result,
  audioResult,
  error,
  onChangeAspect,
  onStartExport,
  onCancelExport,
  onDownloadResult,
  onClose,
}: ExportModalProps) {
  if (!open) return null;

  const percent = Math.round(progress * 100);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-md rounded-xl border border-white/15 bg-[#121216] p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 id="export-dialog-title" className="font-display text-lg font-semibold text-[#F4F2ED]">
            导出视频文件
          </h2>
          <button
            type="button"
            aria-label="关闭导出窗口"
            onClick={() => {
              if (isExporting) onCancelExport();
              onClose();
            }}
            className="rounded-lg p-1.5 text-[#A1A1AA] hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-2 text-sm text-[#A1A1AA]">
          将在本地浏览器把逐字动态画面与完整音轨合成为视频文件，并同步导出一份完整 MP3 音频。
        </p>

        {!isExporting && !result && (
          <div className="mt-5 space-y-4">
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#A1A1AA]">画幅比例</div>
              <div className="grid grid-cols-2 gap-2 rounded-lg bg-[#0A0A0C] p-1">
                <button
                  type="button"
                  onClick={() => onChangeAspect('16:9')}
                  className={`rounded-md py-2 text-xs font-medium transition-colors cursor-pointer ${
                    aspect === '16:9'
                      ? 'bg-[#1D1D22] text-[#F4F2ED]'
                      : 'text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  16:9 横屏（1280×720）
                </button>
                <button
                  type="button"
                  onClick={() => onChangeAspect('9:16')}
                  className={`rounded-md py-2 text-xs font-medium transition-colors cursor-pointer ${
                    aspect === '9:16'
                      ? 'bg-[#1D1D22] text-[#F4F2ED]'
                      : 'text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  9:16 竖屏（720×1280）
                </button>
              </div>
            </div>

            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-950/30 p-3 text-xs text-red-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-white/10 px-4 py-2 text-xs font-medium text-[#D4D4D8] hover:bg-white/5 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={onStartExport}
                className="inline-flex items-center gap-2 rounded-lg bg-[#E04F33] px-5 py-2 text-xs font-semibold text-white hover:bg-[#C94329] cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>开始合成并下载</span>
              </button>
            </div>
          </div>
        )}

        {isExporting && (
          <div className="mt-6 space-y-4">
            <div className="flex items-center justify-between text-xs text-[#D4D4D8]">
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E04F33]" />
                {stageLabel || '正在生成视频...'}
              </span>
              <span className="font-mono tabular-nums">{percent}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full bg-[#E04F33] transition-all duration-150"
                style={{ width: `${Math.max(4, percent)}%` }}
              />
            </div>
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={onCancelExport}
                className="rounded-lg border border-white/10 px-4 py-2 text-xs font-medium text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                中止导出
              </button>
            </div>
          </div>
        )}

        {result && !isExporting && (
          <div className="mt-6 space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-emerald-500/30 bg-emerald-950/25 p-3.5 text-sm text-emerald-100">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <div className="min-w-0 space-y-1">
                <div className="font-medium">
                  {audioResult ? '视频与 MP3 音频已准备就绪' : '视频文件已准备就绪'}
                </div>
                <div className="truncate text-xs text-emerald-200/80 tabular-nums">
                  {result.fileName} · {(result.blob.size / (1024 * 1024)).toFixed(2)} MB
                </div>
                {audioResult && (
                  <div className="truncate text-xs text-emerald-200/80 tabular-nums">
                    {audioResult.fileName} · {(audioResult.blob.size / (1024 * 1024)).toFixed(2)} MB
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-white/10 px-4 py-2 text-xs font-medium text-[#D4D4D8] hover:bg-white/5 cursor-pointer"
              >
                完成
              </button>
              <button
                type="button"
                onClick={onDownloadResult}
                className="inline-flex items-center gap-2 rounded-lg bg-[#E04F33] px-5 py-2 text-xs font-semibold text-white hover:bg-[#C94329] cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{audioResult ? '下载视频与 MP3' : '下载视频文件'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
