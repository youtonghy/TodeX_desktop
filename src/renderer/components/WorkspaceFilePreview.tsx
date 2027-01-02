import { useEffect, useMemo, useRef, useState } from 'react';
import { IconFileReduceLine } from '@/components/foundations/icons/icons';
import { Button } from '@/components/base/buttons/button';
import { Textarea } from '@/components/base/textarea/textarea';
import { CodeBlock } from '@/components/ui/code-block';
import { EmptyState } from '@/components/ui/empty-state';
import { externalHref, Markdown, type MarkdownComponents } from '@/components/ui/markdown';
import { ConfirmDialog, Modal } from '@/components/ui/modal';
import { SpinnerIcon } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast-store';
import { baseMarkdownComponents } from './markdownComponents';
import { lineRangeForOffsets, selectionInside, selectionStartOffset, type TextLineRange } from '../lib/selection';
import {
  type IncompatiblePreviewReason,
  type PreviewFileLike,
  fileFormatLabel,
  fileNameOf,
  validatePreviewFile,
} from '../lib/filePreviewPolicy';
import { buildConflictMergeDocument, conflictMarkersRemain, WORKSPACE_FILE_MAX_TEXT_BYTES } from '../session/helpers';
import { workspaceLinkTarget } from '../session/workspace/workspaceHelpers';
import { utf8ByteLength } from '@todex/protocol/todex';
import { useT } from '../i18n';

export type PreviewFile = PreviewFileLike;

export type ReferenceSelection = { text: string; lineStart?: number; lineEnd?: number };

/** Result of a compare-and-save attempt; 'conflict' means the backend answered
 * 409 because expectedText no longer matches the on-disk contents. */
export type WorkspaceFileSaveOutcome = 'saved' | 'conflict' | 'failed';

type QuoteTarget = { text: string; left: number; top: number; range?: TextLineRange };

/** Safe incompatible-format view shown whenever a file falls outside the preview allowlist. */
export function IncompatibleFilePreview({
  path,
  reason = 'incompatible-format',
  formatLabel,
}: {
  path: string;
  reason?: IncompatiblePreviewReason;
  formatLabel?: string;
}) {
  const t = useT();
  const format = formatLabel || fileFormatLabel(path);
  const title = reason === 'browser-required'
    ? t('filePreview.browserRequiredTitle')
    : t('filePreview.incompatibleTitle');
  const description = reason === 'browser-required'
    ? t('filePreview.browserRequiredBody', { format })
    : t('filePreview.incompatibleBody', { format });
  return (
    <EmptyState
      size="sm"
      icon={IconFileReduceLine}
      title={title}
      description={(
        <span className="flex flex-col gap-1">
          <span>{description}</span>
          <span className="text-caption-1-regular text-text-tertiary">{t('filePreview.securityHint')}</span>
        </span>
      )}
      className="py-12"
    />
  );
}

export function WorkspaceFilePreview({
  file,
  workspacePath,
  onOpenFileLink,
  onAddReference,
  onSaveFile,
  onReloadFile,
  onDirtyChange,
}: {
  file: PreviewFile | null;
  workspacePath?: string;
  onOpenFileLink?: (filePath: string) => void;
  onAddReference?: (selection: ReferenceSelection) => void;
  onSaveFile?: (path: string, text: string, expectedText: string) => Promise<WorkspaceFileSaveOutcome>;
  onReloadFile?: (path: string) => Promise<PreviewFile | null>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const t = useT();
  const containerRef = useRef<HTMLDivElement>(null);
  const [quote, setQuote] = useState<QuoteTarget | null>(null);

  const validated = useMemo(() => (file ? validatePreviewFile(file) : null), [file]);
  const isTextPreview = Boolean(validated && validated.ok && validated.kind !== 'image');
  const editable = Boolean(onSaveFile && file && isTextPreview && typeof file.text === 'string');

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [baseline, setBaseline] = useState('');
  const [saving, setSaving] = useState(false);
  const [mergePending, setMergePending] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [conflictLoading, setConflictLoading] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeDraft, setMergeDraft] = useState('');
  const [mergeError, setMergeError] = useState('');
  const remoteTextRef = useRef('');
  const dirty = editing && draft !== baseline;

  const filePath = file?.path ?? '';
  useEffect(() => {
    setEditing(false);
    setSaving(false);
    setMergePending(false);
    setConflictOpen(false);
    setMergeOpen(false);
    setMergeError('');
    setDraft('');
    setBaseline('');
  }, [filePath]);

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  const beginEdit = () => {
    if (!file || !isTextPreview || typeof file.text !== 'string') return;
    setDraft(file.text);
    setBaseline(file.text);
    setMergePending(false);
    setEditing(true);
  };

  const cancelEdit = () => {
    if (dirty && !window.confirm(t('filePreview.discardChanges'))) return;
    setEditing(false);
    setMergePending(false);
  };

  const save = async () => {
    if (!file || !onSaveFile || saving || !dirty) return;
    if (utf8ByteLength(draft) > WORKSPACE_FILE_MAX_TEXT_BYTES) {
      toast.danger(t('filePreview.tooLarge'));
      return;
    }
    setSaving(true);
    try {
      const outcome = await onSaveFile(file.path, draft, baseline);
      if (outcome === 'saved') {
        setBaseline(draft);
        setMergePending(false);
        setEditing(false);
        toast.success(t('filePreview.saved'));
      } else if (outcome === 'conflict') {
        setConflictOpen(true);
      }
    } finally {
      setSaving(false);
    }
  };

  const mergeFromRemote = async () => {
    if (!file || !onReloadFile || conflictLoading) return;
    setConflictLoading(true);
    try {
      const latest = await onReloadFile(file.path);
      if (!latest || typeof latest.text !== 'string') {
        toast.danger(t('filePreview.mergeUnavailable'));
        return;
      }
      remoteTextRef.current = latest.text;
      setMergeDraft(buildConflictMergeDocument(draft, latest.text, t('filePreview.mergeMarkerLocal'), t('filePreview.mergeMarkerRemote')));
      setMergeError('');
      setConflictOpen(false);
      setMergeOpen(true);
    } finally {
      setConflictLoading(false);
    }
  };

  const adoptMerge = () => {
    if (conflictMarkersRemain(mergeDraft)) {
      setMergeError(t('filePreview.mergeMarkersLeft'));
      return;
    }
    setDraft(mergeDraft);
    setBaseline(remoteTextRef.current);
    setMergePending(true);
    setMergeOpen(false);
    setEditing(true);
  };

  const quotable = Boolean(!editing && onAddReference && isTextPreview && file && typeof file.text === 'string' && file.text);

  useEffect(() => {
    if (!quotable) { setQuote(null); return; }
    const update = () => {
      const container = containerRef.current;
      if (!container) { setQuote(null); return; }
      const info = selectionInside(container);
      if (!info) { setQuote(null); return; }
      let range: TextLineRange | undefined;
      const codeElement = container.querySelector<HTMLElement>('.code-block-code');
      const source = file?.text;
      // Comparing textContent would rebuild the whole file's text on every
      // selection change; the code block marks when its text is the source.
      if (source && codeElement?.dataset.codeSynced === 'true') {
        const start = selectionStartOffset(codeElement);
        if (start !== null) range = lineRangeForOffsets(source, start, start + info.text.length);
      }
      setQuote({ ...info, range });
    };
    const hide = () => setQuote(null);
    document.addEventListener('selectionchange', update);
    document.addEventListener('scroll', hide, true);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('scroll', hide, true);
    };
  }, [quotable, file]);

  const addQuote = () => {
    if (!quote || !onAddReference) return;
    onAddReference({ text: quote.text, ...quote.range });
    window.getSelection()?.removeAllRanges();
    setQuote(null);
  };

  // Hardened link handling for Markdown previews: only safe http(s)/mailto
  // links open externally; safe workspace file links delegate to the preview
  // opener; everything else (javascript:, data:, vbscript:, relative navigation) is blocked.
  const previewMarkdownComponents = useMemo<MarkdownComponents>(() => ({
    ...baseMarkdownComponents,
    a: ({ href, children, node: _node, ref: _ref, ...props }) => {
      const target = onOpenFileLink ? workspaceLinkTarget(href, workspacePath) : null;
      const fileTarget = target && target.kind !== 'browser-url' ? target.filePath : null;
      const external = !fileTarget && externalHref(href);
      return (
        <a
          {...props}
          href={external ? href : '#'}
          {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          onClick={(event) => {
            if (fileTarget && onOpenFileLink) {
              event.preventDefault();
              onOpenFileLink(fileTarget);
              return;
            }
            if (!external) event.preventDefault();
          }}
        >
          {children}
        </a>
      );
    },
  }), [onOpenFileLink, workspacePath]);

  let content: React.ReactNode;
  if (!file || !validated) {
    content = <p className="text-caption-1-regular text-text-tertiary">{t('filePreview.hint')}</p>;
  } else if (editing) {
    content = (
      <Textarea
        aria-label={t('filePreview.editorLabel')}
        value={draft}
        onChange={setDraft}
        isDisabled={saving}
        rows={Math.min(40, Math.max(16, draft.split('\n').length + 2))}
        inputClassName="font-mono text-caption-1-regular"
      />
    );
  } else if (!validated.ok) {
    if (validated.reason === 'no-image-data') {
      content = <p className="text-caption-1-regular text-text-tertiary">{t('filePreview.noImageData')}</p>;
    } else {
      content = <IncompatibleFilePreview path={file.path} reason={validated.reason} formatLabel={validated.formatLabel} />;
    }
  } else if (validated.kind === 'image') {
    content = (
      <img
        src={validated.dataUrl}
        alt={file.name || fileNameOf(file.path) || t('filePreview.imageAlt')}
        className="block h-auto max-w-full rounded-lg object-contain"
      />
    );
  } else if (validated.empty) {
    content = <p className="text-caption-1-regular text-text-tertiary">{file.sizeBytes ? t('filePreview.noText') : t('filePreview.empty')}</p>;
  } else if (validated.kind === 'markdown') {
    content = <Markdown components={previewMarkdownComponents}>{validated.text}</Markdown>;
  } else {
    content = <CodeBlock code={validated.text} language={validated.language} className="my-0 min-w-0" />;
  }

  return (
    <div ref={containerRef} className="min-w-0">
      {editable ? (
        <div className="mb-2 flex items-center justify-end gap-2">
          {editing ? (
            <>
              {mergePending ? <span className="text-caption-1-regular text-status-yellow-text">{t('filePreview.mergePending')}</span> : null}
              {dirty ? <span className="text-caption-1-regular text-text-tertiary">{t('filePreview.unsaved')}</span> : null}
              <Button size="small" variant="secondary" disabled={saving} onClick={cancelEdit}>{t('filePreview.cancelEdit')}</Button>
              <Button
                size="small"
                disabled={!dirty || saving}
                aria-busy={saving || undefined}
                leadingIcon={saving ? SpinnerIcon : undefined}
                onClick={() => void save()}
              >
                {saving ? t('filePreview.saving') : t('filePreview.save')}
              </Button>
            </>
          ) : (
            <Button size="small" variant="secondary" onClick={beginEdit}>{t('filePreview.edit')}</Button>
          )}
        </div>
      ) : null}
      {content}
      {quote ? (
        <div className="fixed z-50 -translate-x-1/2" style={{ left: quote.left, top: quote.top }}>
          <Button size="small" variant="secondary" className="shadow-dropdown" onClick={addQuote}>{t('filePreview.addToChat')}</Button>
        </div>
      ) : null}
      <ConfirmDialog
        isOpen={conflictOpen}
        onOpenChange={setConflictOpen}
        title={t('filePreview.conflictTitle')}
        description={t('filePreview.conflictBody')}
        cancelLabel={t('filePreview.keepEditing')}
        confirmLabel={t('filePreview.compareMerge')}
        isConfirmDisabled={conflictLoading}
        onConfirm={() => void mergeFromRemote()}
      />
      <Modal
        isOpen={mergeOpen}
        onOpenChange={(open) => { setMergeOpen(open); if (!open) setMergeError(''); }}
        title={t('filePreview.mergeTitle')}
        description={t('filePreview.mergeHint')}
        size="3xl"
        bodyClassName="flex flex-col gap-2"
        footer={(
          <>
            <Button variant="secondary" onClick={() => setMergeOpen(false)}>{t('filePreview.mergeBack')}</Button>
            <Button onClick={adoptMerge}>{t('filePreview.mergeAdopt')}</Button>
          </>
        )}
      >
        <Textarea
          aria-label={t('filePreview.mergeEditorLabel')}
          value={mergeDraft}
          onChange={(value) => { setMergeDraft(value); setMergeError(''); }}
          rows={20}
          inputClassName="font-mono text-caption-1-regular"
        />
        {mergeError ? <p className="text-caption-1-regular text-text-error-primary">{mergeError}</p> : null}
      </Modal>
    </div>
  );
}
