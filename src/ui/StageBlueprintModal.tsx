import { useRef, useState } from 'react';
import { Check, Code2, Copy, Download, Upload, X } from 'lucide-react';
import { studioController } from '../controller/StudioController';
import {
  deserializeStageBlueprint,
  serializeStageBlueprint,
  type StageBlueprint,
} from '../obstacles/StageBlueprint';
import { useStageEditorStore } from '../store/stageEditorStore';
import { useStudioStore } from '../store/studioStore';

export function StageBlueprintModal() {
  const open = useStageEditorStore((s) => s.jsonModalOpen);
  const setOpen = useStageEditorStore((s) => s.setJsonModalOpen);
  const draftBlueprint = useStageEditorStore((s) => s.draftBlueprint);
  const applyEdit = useStageEditorStore((s) => s.applyEdit);

  if (!open) return null;

  return (
    <StageBlueprintModalDialog
      draftBlueprint={draftBlueprint}
      onClose={() => {
        setOpen(false);
      }}
      onApply={(blueprint) => {
        applyEdit(blueprint, null);
        if (useStudioStore.getState().simConfig.customStage || blueprint.stageRules !== undefined) {
          useStudioStore.getState().setCustomStage(blueprint, true);
        }
        studioController.fitEditorCamera(blueprint);
        setOpen(false);
      }}
    />
  );
}

interface StageBlueprintModalDialogProps {
  readonly draftBlueprint: StageBlueprint;
  readonly onClose: () => void;
  readonly onApply: (blueprint: StageBlueprint) => void;
}

function StageBlueprintModalDialog({
  draftBlueprint,
  onClose,
  onApply,
}: StageBlueprintModalDialogProps) {
  const [jsonText, setJsonText] = useState(() => serializeStageBlueprint(draftBlueprint));
  const [errorText, setErrorText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleApply = () => {
    const res = deserializeStageBlueprint(jsonText);
    if (!res.ok) {
      setErrorText(res.error);
      return;
    }
    setErrorText(null);
    onApply(res.blueprint);
  };

  const handleCopy = () => {
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(jsonText).then(() => {
        setCopied(true);
        setTimeout(() => {
          setCopied(false);
        }, 1600);
      });
    }
  };

  const handleDownload = () => {
    const res = deserializeStageBlueprint(jsonText);
    const out = res.ok ? serializeStageBlueprint(res.blueprint) : jsonText;
    const blob = new Blob([out], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${draftBlueprint.id || 'custom-stage'}.stage.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Stage Blueprint JSON"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border-subtle bg-bg-panel shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border-subtle bg-bg-header px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Code2 className="h-4 w-4 text-accent-cyan" />
            <h2 className="font-display text-xs font-semibold tracking-wider text-text-primary uppercase">
              Stage Blueprint JSON (v1)
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close Stage JSON modal"
            onClick={onClose}
            className="rounded p-1 text-text-secondary transition-colors hover:bg-bg-elevated hover:text-text-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-2.5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-text-secondary">
              Export, share, or paste any pure JSON <code className="text-cyan-300">StageBlueprint</code>.
            </p>
            <div className="flex items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                aria-label="Load Stage Blueprint JSON file"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  void file.text().then((text) => {
                    setJsonText(text);
                    setErrorText(null);
                  });
                }}
              />
              <button
                type="button"
                onClick={() => {
                  fileInputRef.current?.click();
                }}
                className="flex h-7 items-center gap-1 rounded-md border border-border-subtle bg-bg-elevated px-2.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-border-active hover:text-cyan-300"
              >
                <Upload className="h-3.5 w-3.5 text-accent-cyan" />
                <span>Load .json</span>
              </button>
              <button
                type="button"
                onClick={handleCopy}
                className="flex h-7 items-center gap-1 rounded-md border border-border-subtle bg-bg-elevated px-2.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-border-active hover:text-cyan-300"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-accent-cyan" />
                )}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="flex h-7 items-center gap-1 rounded-md border border-border-subtle bg-bg-elevated px-2.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-border-active hover:text-cyan-300"
              >
                <Download className="h-3.5 w-3.5 text-accent-cyan" />
                <span>Download .json</span>
              </button>
            </div>
          </div>

          <textarea
            aria-label="Stage Blueprint JSON content"
            value={jsonText}
            onChange={(e) => {
              setJsonText(e.target.value);
              if (errorText) setErrorText(null);
            }}
            spellCheck={false}
            rows={16}
            className="panel-scroll w-full resize-none rounded-lg border border-border-subtle bg-bg-arena p-3 font-mono text-[11px] leading-relaxed text-cyan-200 focus:border-border-active focus:outline-none"
          />

          {errorText ? (
            <div
              data-testid="stage-json-error"
              className="rounded-md border border-accent-crimson/50 bg-accent-crimson/15 px-3 py-1.5 font-mono text-[11px] text-rose-200"
            >
              {errorText}
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-border-subtle bg-bg-header px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-md border border-border-subtle bg-bg-elevated px-3 text-xs font-medium text-slate-300 transition-colors hover:text-text-primary"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="stage-json-apply-btn"
            onClick={handleApply}
            className="h-8 rounded-md border border-accent-cyan/60 bg-accent-cyan/20 px-4 text-xs font-semibold text-cyan-200 transition-colors hover:bg-accent-cyan/30"
          >
            Import Blueprint
          </button>
        </div>
      </div>
    </div>
  );
}
