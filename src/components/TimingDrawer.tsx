import { X, RotateCcw, Minus, Plus } from 'lucide-react';
import { formatTimecode } from '../audio/audioUtils';
import { getVisibleLyricLineText } from '../core/lyrics';
import type { AlignedLine, LyricsSource } from '../types/lyricVideo';

interface TimingDrawerProps {
  open: boolean;
  lines: AlignedLine[];
  lyricsSource?: LyricsSource;
  timingOffset: number;
  activeLineIndex: number | null;
  onClose: () => void;
  onChangeOffset: (newOffset: number) => void;
  onNudgeLine: (lineIndex: number, deltaStart: number, deltaEnd: number) => void;
  onSeekTo: (time: number) => void;
}

export function TimingDrawer({
  open,
  lines,
  lyricsSource = 'user',
  timingOffset,
  activeLineIndex,
  onClose,
  onChangeOffset,
  onNudgeLine,
  onSeekTo,
}: TimingDrawerProps) {
  if (!open) return null;

  const spokenLines = lines.filter(
    (l) => !l.isBlank && !l.isDirective && l.tokens.some((t) => t.isSpeakable),
  );

  return (
    <aside
      aria-label="时间轴微调面板"
      className="mt-6 rounded-xl border border-white/10 bg-[#111114] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div>
          <h2 className="font-display text-base font-semibold text-[#F4F2ED]">
            {lyricsSource === 'auto'
              ? '时间轴微调（音频自动识别歌词 · 仅供参考）'
              : '时间轴微调（歌词文本严格锁定）'}
          </h2>
          <p className="mt-0.5 text-xs text-[#A1A1AA]">
            {lyricsSource === 'auto'
              ? '仅调整演唱出现时间，识别歌词仅供参考'
              : '仅调整演唱出现时间，原稿文字与标点保持 100% 一致'}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#0A0A0C] px-3 py-1.5 text-xs">
            <span className="text-[#A1A1AA]">全局偏移</span>
            <button
              type="button"
              aria-label="全局提前 0.1 秒"
              onClick={() => onChangeOffset(Number((timingOffset - 0.1).toFixed(2)))}
              className="rounded p-1 text-[#F4F2ED] hover:bg-white/10 cursor-pointer"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="w-14 text-center font-mono text-[#F4F2ED] tabular-nums">
              {timingOffset >= 0 ? `+${timingOffset.toFixed(2)}s` : `${timingOffset.toFixed(2)}s`}
            </span>
            <button
              type="button"
              aria-label="全局延后 0.1 秒"
              onClick={() => onChangeOffset(Number((timingOffset + 0.1).toFixed(2)))}
              className="rounded p-1 text-[#F4F2ED] hover:bg-white/10 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            {timingOffset !== 0 && (
              <button
                type="button"
                aria-label="重置全局偏移"
                onClick={() => onChangeOffset(0)}
                className="rounded p-1 text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            aria-label="关闭时间轴微调面板"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-2 text-[#A1A1AA] hover:bg-white/5 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="mt-4 max-h-72 overflow-y-auto divide-y divide-white/5">
        {spokenLines.map((line) => {
          const isCurrent = line.lineIndex === activeLineIndex;
          return (
            <div
              key={line.lineIndex}
              className={`flex flex-wrap items-center justify-between gap-4 py-2.5 px-2 rounded-lg transition-colors ${
                isCurrent ? 'bg-white/5' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => onSeekTo(Math.max(0, line.start + timingOffset))}
                className="flex-1 min-w-[200px] text-left text-sm text-[#F4F2ED] hover:text-[#E04F33] transition-colors cursor-pointer"
              >
                {getVisibleLyricLineText(line.tokens)}
              </button>

              <div className="flex items-center gap-3 text-xs font-mono text-[#A1A1AA] tabular-nums shrink-0">
                <span>
                  {formatTimecode(line.start + timingOffset, true)} →{' '}
                  {formatTimecode(line.end + timingOffset, true)}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={`将第 ${line.lineIndex + 1} 行提前 0.1 秒`}
                    onClick={() => onNudgeLine(line.lineIndex, -0.1, -0.1)}
                    className="rounded border border-white/10 px-2 py-1 text-[11px] text-[#D4D4D8] hover:bg-white/10 cursor-pointer"
                  >
                    -0.1s
                  </button>
                  <button
                    type="button"
                    aria-label={`将第 ${line.lineIndex + 1} 行延后 0.1 秒`}
                    onClick={() => onNudgeLine(line.lineIndex, 0.1, 0.1)}
                    className="rounded border border-white/10 px-2 py-1 text-[11px] text-[#D4D4D8] hover:bg-white/10 cursor-pointer"
                  >
                    +0.1s
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
