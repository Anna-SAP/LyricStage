import { X } from 'lucide-react';
import {
  getLyricPositionOption,
  normalizeLyricPosition,
  type LyricPositionOption,
} from '../core/lyricPosition';
import type { LyricPosition } from '../types/lyricVideo';

interface LyricPositionDrawerProps {
  open: boolean;
  lyricPosition?: LyricPosition;
  onChange: (next: LyricPosition) => void;
  onClose: () => void;
}

function MiniStagePreview({ option, selected }: { option: LyricPositionOption; selected: boolean }) {
  const horizClass =
    option.align === 'left'
      ? 'items-start left-2'
      : option.align === 'right'
        ? 'items-end right-2'
        : 'items-center left-1/2 -translate-x-1/2';

  const vertClass =
    option.vertical === 'top'
      ? 'top-2.5'
      : option.vertical === 'bottom'
        ? 'bottom-2.5'
        : 'top-1/2 -translate-y-1/2';

  const accentBar = selected ? 'bg-[#E04F33]' : 'bg-[#F4F2ED]/85';
  const dimBar = selected ? 'bg-[#E04F33]/45' : 'bg-white/30';

  return (
    <div
      aria-hidden="true"
      className="relative h-11 w-[74px] shrink-0 overflow-hidden rounded border border-white/10 bg-[#070709]"
    >
      {/* Top-left watermark indicator */}
      <span className="absolute left-1.5 top-1 h-[2px] w-3 rounded-full bg-white/20" />
      {/* Lyric stack preview */}
      <div className={`absolute flex flex-col gap-[2px] ${horizClass} ${vertClass}`}>
        <span className={`h-[2px] w-6 rounded-full ${dimBar}`} />
        <span className={`h-[3px] w-8 rounded-full ${accentBar}`} />
        <span className={`h-[2px] w-5 rounded-full ${dimBar}`} />
      </div>
      {/* Bottom waveform indicator */}
      <span className="absolute bottom-1 left-1/2 h-[2px] w-7 -translate-x-1/2 rounded-full bg-white/20" />
    </div>
  );
}

const TOP_ROW: LyricPosition[] = ['top_left', 'top_center', 'top_right'];
const BOTTOM_ROW: LyricPosition[] = ['bottom_left', 'bottom_center', 'bottom_right'];

export function LyricPositionDrawer({
  open,
  lyricPosition,
  onChange,
  onClose,
}: LyricPositionDrawerProps) {
  if (!open) return null;

  const current = normalizeLyricPosition(lyricPosition);

  const renderOptionButton = (posId: LyricPosition, fullWidth?: boolean) => {
    const opt = getLyricPositionOption(posId);
    const selected = current === opt.id;
    return (
      <button
        key={opt.id}
        type="button"
        aria-pressed={selected}
        onClick={() => onChange(opt.id)}
        className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer ${
          fullWidth ? 'w-full' : ''
        } ${
          selected
            ? 'border-[#E04F33] bg-[#E04F33]/12 text-[#F4F2ED]'
            : 'border-white/10 bg-[#0A0A0C] text-[#D4D4D8] hover:border-white/25 hover:bg-white/[0.03]'
        }`}
      >
        <MiniStagePreview option={opt} selected={selected} />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <span>{opt.labelZh}</span>
            {opt.id === 'center' && (
              <span className="text-[10px] font-normal text-[#A1A1AA]">默认</span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-[#71717A]">{opt.shortDescZh}</div>
        </div>
      </button>
    );
  };

  return (
    <aside
      aria-label="歌词显示位置设置面板"
      className="mt-6 rounded-xl border border-white/10 bg-[#111114] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div>
          <h2 className="font-display text-base font-semibold text-[#F4F2ED]">歌词显示位置</h2>
          <p className="mt-0.5 text-xs text-[#A1A1AA]">
            实时预览并同步生效于分享链接与导出的视频文件，自动避让左上角歌名与底部声波条
          </p>
        </div>

        <button
          type="button"
          aria-label="关闭歌词位置设置面板"
          onClick={onClose}
          className="rounded-lg border border-white/10 p-2 text-[#A1A1AA] hover:bg-white/5 hover:text-white cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-4 space-y-2.5">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {TOP_ROW.map((id) => renderOptionButton(id))}
        </div>
        <div>{renderOptionButton('center', true)}</div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {BOTTOM_ROW.map((id) => renderOptionButton(id))}
        </div>
      </div>
    </aside>
  );
}
