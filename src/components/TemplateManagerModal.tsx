import {
  CloudUpload,
  Copy,
  Crop,
  Eraser,
  Eye,
  Lock,
  LogOut,
  Magnet,
  Plus,
  RefreshCw,
  Scissors,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  DEFAULT_STUDIO_OPTIONS,
  getAudienceLabel,
  getSlotShotBreakdown,
  getTemplateAudience,
  getTemplateClickLabel,
  type CustomTemplate,
  type CustomTemplateSlot,
  type StudioOptions,
  type TemplateAudience,
  type TemplateLayerMode,
  type TemplateSlotMode,
} from '../types/booth';
import { useAuth } from '../context/AuthContext';
import {
  createCloudTemplate,
  deleteCloudTemplate,
  fetchLocalUnmigratedTemplates,
  migrateLocalTemplatesToCloud,
  updateCloudTemplate,
} from '../lib/templateCloud';
import { renderStripToCanvas } from '../utils/stripRenderer';
import {
  analyzeUploadedTemplateFile,
  cropTemplateToBounds,
  generateSampleDuoFrames,
  punchOutExactRectangles,
  punchOutSlotBoxes,
  reanalyzeImageDataUrl,
  snapSlotsToPixelEdges,
  type TemplateBounds,
} from '../utils/templateConverter';

interface TemplateManagerModalProps {
  open: boolean;
  ownerId: string;
  templates: CustomTemplate[];
  loading: boolean;
  studioOptions?: StudioOptions;
  localFrames?: string[];
  partnerFrames?: string[];
  localOnLeft?: boolean;
  onClose: () => void;
  onChangeOwnerId: (nextId: string) => void;
  onTemplatesChanged: () => Promise<void>;
  onSelectTemplate: (template: CustomTemplate) => void;
  canApplyToStudio: boolean;
}

type DragKind = 'move' | 'se' | 'n' | 's' | 'e' | 'w';

interface DragState {
  slotId: string;
  kind: DragKind;
  startX: number;
  startY: number;
  origSlot: CustomTemplateSlot;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function sanitizeIdInput(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32);
}

async function ensureDataUrl(src: string): Promise<string> {
  if (src.startsWith('data:image/')) return src;
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth || img.width;
      c.height = img.naturalHeight || img.height;
      const ctx = c.getContext('2d');
      if (!ctx) return reject(new Error('Canvas unavailable'));
      ctx.drawImage(img, 0, 0);
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('Could not load image for analysis.'));
    img.src = src;
  });
}

export function TemplateManagerModal({
  open,
  ownerId,
  templates,
  loading,
  studioOptions,
  localFrames = [],
  partnerFrames = [],
  localOnLeft = true,
  onClose,
  onChangeOwnerId,
  onTemplatesChanged,
  onSelectTemplate,
  canApplyToStudio,
}: TemplateManagerModalProps) {
  const {
    user,
    authReady,
    isAdmin,
    adminChecking,
    adminError,
    authBusy,
    authError,
    signInWithGoogle,
    signInWithGoogleRedirect,
    signOutUser,
    recheckAdmin,
  } = useAuth();
  const [ownerDraft, setOwnerDraft] = useState(ownerId);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState('');
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [originalImageDataUrl, setOriginalImageDataUrl] = useState<string | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({ w: 1200, h: 1800 });
  const [hasTransparency, setHasTransparency] = useState(false);
  const [layerMode, setLayerMode] = useState<TemplateLayerMode>('background');
  const [audience, setAudience] = useState<TemplateAudience>('both');
  const [templateBounds, setTemplateBounds] = useState<TemplateBounds | null>(null);
  const [showBoundsGuide, setShowBoundsGuide] = useState(true);
  const [slots, setSlots] = useState<CustomTemplateSlot[]>([]);
  const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null);
  const [editorMode, setEditorMode] = useState<'edit' | 'preview'>('edit');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [imageModified, setImageModified] = useState(false);
  const [localUnmigrated, setLocalUnmigrated] = useState<CustomTemplate[]>([]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  useEffect(() => {
    setOwnerDraft(ownerId);
  }, [ownerId]);

  useEffect(() => {
    if (!open || !isAdmin) {
      setLocalUnmigrated([]);
      return;
    }
    const cloudIds = new Set(templates.map((t) => t.id));
    let cancelled = false;
    fetchLocalUnmigratedTemplates(cloudIds).then((missing) => {
      if (!cancelled) setLocalUnmigrated(missing);
    });
    return () => {
      cancelled = true;
    };
  }, [open, isAdmin, templates]);

  const sampleFrames = useMemo(() => {
    if (typeof document === 'undefined') return { local: [], partner: [] };
    return generateSampleDuoFrames();
  }, []);

  const previewLocalFrames =
    localFrames.length > 0 && partnerFrames.length > 0 ? localFrames : sampleFrames.local;
  const previewPartnerFrames =
    localFrames.length > 0 && partnerFrames.length > 0 ? partnerFrames : sampleFrames.partner;

  const selectedSlot = useMemo(
    () => slots.find((s) => s.id === selectedSlotId) ?? null,
    [slots, selectedSlotId]
  );

  const hasCroppableMargin = Boolean(
    templateBounds &&
      (templateBounds.x > 0.02 ||
        templateBounds.y > 0.02 ||
        templateBounds.w < 0.96 ||
        templateBounds.h < 0.96)
  );

  // Render live preview whenever preview tab is open
  useEffect(() => {
    if (!open || editorMode !== 'preview' || !imageDataUrl || !previewCanvasRef.current) return;
    if (previewLocalFrames.length === 0 || previewPartnerFrames.length === 0) return;

    const tempTemplate: CustomTemplate = {
      id: editingId || 'preview',
      ownerId: ownerId || 'preview',
      name: templateName || 'Preview',
      width: imgSize.w,
      height: imgSize.h,
      layerMode,
      audience,
      hasTransparency,
      slots,
      imageUrl: imageDataUrl,
      createdAt: '',
      updatedAt: '',
    };

    const opts: StudioOptions = {
      ...(studioOptions ?? DEFAULT_STUDIO_OPTIONS),
      layout: 'custom',
      customTemplateId: tempTemplate.id,
    };

    renderStripToCanvas(
      previewCanvasRef.current,
      previewLocalFrames,
      previewPartnerFrames,
      localOnLeft,
      opts,
      tempTemplate
    ).catch((err) => {
      console.error('Preview render failed:', err);
    });
  }, [
    open,
    editorMode,
    imageDataUrl,
    editingId,
    ownerId,
    templateName,
    imgSize.w,
    imgSize.h,
    layerMode,
    hasTransparency,
    slots,
    studioOptions,
    previewLocalFrames,
    previewPartnerFrames,
    localOnLeft,
  ]);

  // Arrow-key precision nudging for the selected slot
  useEffect(() => {
    if (!open || editorMode !== 'edit' || !selectedSlotId) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const step = e.shiftKey ? 0.01 : 0.002;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setSlots((prev) =>
          prev.map((s) =>
            s.id === selectedSlotId
              ? { ...s, x: Number(clamp(s.x - step, 0, 1 - s.w).toFixed(4)) }
              : s
          )
        );
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setSlots((prev) =>
          prev.map((s) =>
            s.id === selectedSlotId
              ? { ...s, x: Number(clamp(s.x + step, 0, 1 - s.w).toFixed(4)) }
              : s
          )
        );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlots((prev) =>
          prev.map((s) =>
            s.id === selectedSlotId
              ? { ...s, y: Number(clamp(s.y - step, 0, 1 - s.h).toFixed(4)) }
              : s
          )
        );
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlots((prev) =>
          prev.map((s) =>
            s.id === selectedSlotId
              ? { ...s, y: Number(clamp(s.y + step, 0, 1 - s.h).toFixed(4)) }
              : s
          )
        );
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, editorMode, selectedSlotId]);

  // Close modal on Escape key when not editing a text field
  useEffect(() => {
    if (!open) return;

    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      onClose();
    };

    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, onClose]);

  const resetEditor = useCallback(() => {
    setEditingId(null);
    setTemplateName('');
    setImageDataUrl(null);
    setOriginalImageDataUrl(null);
    setHasTransparency(false);
    setLayerMode('background');
    setAudience('both');
    setTemplateBounds(null);
    setSlots([]);
    setSelectedSlotId(null);
    setEditorMode('edit');
    setStatusMessage(null);
    setErrorMessage(null);
    setImageModified(false);
  }, []);

  const handleLoadFile = async (file: File) => {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage('Analyzing outer template boundary and locating every photo window…');
    try {
      const result = await analyzeUploadedTemplateFile(file);
      const baseName =
        result.suggestedName ||
        file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
      setEditingId(null);
      setTemplateName(baseName.slice(0, 42) || 'Custom Template');
      setImageDataUrl(result.imageDataUrl);
      setOriginalImageDataUrl(result.imageDataUrl);
      setImgSize({ w: result.width, h: result.height });
      setHasTransparency(result.hasTransparency);
      setLayerMode(result.layerMode);
      setAudience('both');
      setTemplateBounds(result.templateBounds);
      setShowBoundsGuide(true);
      setSlots(result.slots);
      setSelectedSlotId(result.slots[0]?.id ?? null);
      setEditorMode('edit');
      setImageModified(true);
      setStatusMessage(result.note);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to analyze image.');
      setStatusMessage(null);
    } finally {
      setBusy(false);
    }
  };

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleLoadFile(file);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDropActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleLoadFile(file);
  };

  const handleEditExisting = (tpl: CustomTemplate) => {
    setEditingId(tpl.id);
    setTemplateName(tpl.name);
    setImageDataUrl(tpl.imageUrl);
    setOriginalImageDataUrl(tpl.imageUrl);
    setImgSize({ w: tpl.width, h: tpl.height });
    setHasTransparency(tpl.hasTransparency);
    setLayerMode(tpl.layerMode);
    setAudience(getTemplateAudience(tpl));
    setTemplateBounds(null);
    setSlots(tpl.slots.map((s) => ({ ...s })));
    setSelectedSlotId(tpl.slots[0]?.id ?? null);
    setEditorMode('edit');
    setImageModified(false);
    setErrorMessage(null);
    setStatusMessage(`Editing "${tpl.name}". Drag edges, snap borders, or re-analyze.`);
  };

  const handleRedetect = async () => {
    if (!imageDataUrl) return;
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage('Re-scanning template boundary and photo placement windows…');
    try {
      const dataUrl = await ensureDataUrl(imageDataUrl);
      const result = await reanalyzeImageDataUrl(dataUrl);
      setHasTransparency(result.hasTransparency);
      setLayerMode(result.layerMode);
      setTemplateBounds(result.templateBounds);
      setShowBoundsGuide(true);
      setSlots(result.slots);
      setSelectedSlotId(result.slots[0]?.id ?? null);
      if (result.suggestedName && !editingId) {
        setTemplateName(result.suggestedName.slice(0, 42));
      }
      setStatusMessage(result.note);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Auto-detect failed.');
      setStatusMessage(null);
    } finally {
      setBusy(false);
    }
  };

  const handleSnapEdges = async () => {
    if (!imageDataUrl || slots.length === 0) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const dataUrl = await ensureDataUrl(imageDataUrl);
      const snapped = await snapSlotsToPixelEdges(dataUrl, slots, hasTransparency);
      setSlots(snapped);
      setStatusMessage('Snapped slot edges tightly to the nearest frame border.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Edge snapping failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCropToBounds = async () => {
    if (!imageDataUrl || !templateBounds) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const dataUrl = await ensureDataUrl(imageDataUrl);
      const cropped = await cropTemplateToBounds(
        dataUrl,
        templateBounds,
        slots,
        hasTransparency
      );
      setImageDataUrl(cropped.imageDataUrl);
      setImgSize({ w: cropped.width, h: cropped.height });
      setSlots(cropped.slots);
      setTemplateBounds(cropped.bounds);
      setImageModified(true);
      setStatusMessage('Cropped cleanly to the template boundary and remapped all photo slots.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Crop failed.');
    } finally {
      setBusy(false);
    }
  };

  const handlePunchColor = async () => {
    if (!imageDataUrl || slots.length === 0) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const dataUrl = await ensureDataUrl(imageDataUrl);
      const nextUrl = await punchOutSlotBoxes(dataUrl, slots, 42);
      setImageDataUrl(nextUrl);
      setHasTransparency(true);
      setLayerMode('overlay');
      setImageModified(true);
      setStatusMessage('Cleared solid box color inside each slot and switched to overlay mode.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not clear slot colors.');
    } finally {
      setBusy(false);
    }
  };

  const handlePunchExact = async () => {
    if (!imageDataUrl || slots.length === 0) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const dataUrl = await ensureDataUrl(imageDataUrl);
      const nextUrl = await punchOutExactRectangles(dataUrl, slots);
      setImageDataUrl(nextUrl);
      setHasTransparency(true);
      setLayerMode('overlay');
      setImageModified(true);
      setStatusMessage('Cut exact slot openings and switched to overlay mode.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not cut slot openings.');
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreOriginal = () => {
    if (!originalImageDataUrl) return;
    setImageDataUrl(originalImageDataUrl);
    setImageModified(Boolean(!editingId));
    setStatusMessage('Restored original uploaded image.');
  };

  const handleAddSlot = () => {
    if (slots.length >= 12) {
      setErrorMessage('You can place up to 12 photo slots per template.');
      return;
    }
    const newId = `slot-${Date.now().toString(36)}`;
    const offset = (slots.length % 4) * 0.04;
    const nextSlot: CustomTemplateSlot = {
      id: newId,
      x: Number(clamp(0.14 + offset, 0.02, 0.52).toFixed(4)),
      y: Number(clamp(0.12 + offset, 0.02, 0.72).toFixed(4)),
      w: 0.44,
      h: 0.2,
      radius: 0,
      rotation: 0,
      mode: 'duo',
    };
    setSlots((prev) => [...prev, nextSlot]);
    setSelectedSlotId(newId);
    setErrorMessage(null);
  };

  const handleDuplicateSelected = () => {
    if (!selectedSlot || slots.length >= 12) return;
    const newId = `slot-${Date.now().toString(36)}`;
    const copy: CustomTemplateSlot = {
      ...selectedSlot,
      id: newId,
      x: Number(clamp(selectedSlot.x + 0.02, 0, 1 - selectedSlot.w).toFixed(4)),
      y: Number(clamp(selectedSlot.y + selectedSlot.h + 0.02, 0, 1 - selectedSlot.h).toFixed(4)),
    };
    setSlots((prev) => [...prev, copy]);
    setSelectedSlotId(newId);
  };

  const handleDeleteSlot = (slotId: string) => {
    setSlots((prev) => {
      const next = prev.filter((s) => s.id !== slotId);
      if (selectedSlotId === slotId) {
        setSelectedSlotId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const updateSelectedSlot = (patch: Partial<CustomTemplateSlot>) => {
    if (!selectedSlotId) return;
    setSlots((prev) => prev.map((s) => (s.id === selectedSlotId ? { ...s, ...patch } : s)));
  };

  const startSlotDrag = (
    e: ReactPointerEvent<HTMLElement>,
    slot: CustomTemplateSlot,
    kind: DragKind
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedSlotId(slot.id);
    dragRef.current = {
      slotId: slot.id,
      kind,
      startX: e.clientX,
      startY: e.clientY,
      origSlot: { ...slot },
    };
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      const stage = stageRef.current;
      if (!drag || !stage) return;

      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dx = (e.clientX - drag.startX) / rect.width;
      const dy = (e.clientY - drag.startY) / rect.height;
      const o = drag.origSlot;
      const minSize = 0.04;

      setSlots((prev) =>
        prev.map((s) => {
          if (s.id !== drag.slotId) return s;

          if (drag.kind === 'move') {
            return {
              ...s,
              x: Number(clamp(o.x + dx, 0, 1 - o.w).toFixed(4)),
              y: Number(clamp(o.y + dy, 0, 1 - o.h).toFixed(4)),
            };
          }
          if (drag.kind === 'se') {
            return {
              ...s,
              w: Number(clamp(o.w + dx, minSize, 1 - o.x).toFixed(4)),
              h: Number(clamp(o.h + dy, minSize, 1 - o.y).toFixed(4)),
            };
          }
          if (drag.kind === 'e') {
            return { ...s, w: Number(clamp(o.w + dx, minSize, 1 - o.x).toFixed(4)) };
          }
          if (drag.kind === 's') {
            return { ...s, h: Number(clamp(o.h + dy, minSize, 1 - o.y).toFixed(4)) };
          }
          if (drag.kind === 'w') {
            const nextX = clamp(o.x + dx, 0, o.x + o.w - minSize);
            return {
              ...s,
              x: Number(nextX.toFixed(4)),
              w: Number((o.x + o.w - nextX).toFixed(4)),
            };
          }
          if (drag.kind === 'n') {
            const nextY = clamp(o.y + dy, 0, o.y + o.h - minSize);
            return {
              ...s,
              y: Number(nextY.toFixed(4)),
              h: Number((o.y + o.h - nextY).toFixed(4)),
            };
          }
          return s;
        })
      );
    };

    const onUp = () => {
      dragRef.current = null;
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  const handleApplyOwnerId = () => {
    const clean = sanitizeIdInput(ownerDraft);
    if (clean.length < 2) {
      setErrorMessage('Use at least 2 letters or numbers for your Template ID.');
      return;
    }
    setErrorMessage(null);
    onChangeOwnerId(clean);
  };

  const handleSaveTemplate = async (applyAfterSave: boolean) => {
    const cleanOwner = sanitizeIdInput(ownerDraft || ownerId);
    if (cleanOwner.length < 2) {
      setErrorMessage('Enter a Template ID (at least 2 letters/numbers) before saving.');
      return;
    }
    if (!imageDataUrl) {
      setErrorMessage('Upload a PNG, JPEG, or WebP template image first.');
      return;
    }
    if (slots.length === 0) {
      setErrorMessage('Add at least one photo slot before saving.');
      return;
    }

    setBusy(true);
    setErrorMessage(null);
    setStatusMessage('Saving template…');

    try {
      if (cleanOwner !== ownerId) {
        onChangeOwnerId(cleanOwner);
      }

      let savedTemplate: CustomTemplate;

      if (editingId) {
        const existingTpl = templates.find((t) => t.id === editingId);
        if (!existingTpl) throw new Error('Template not found.');
        savedTemplate = await updateCloudTemplate(existingTpl, {
          id: editingId,
          ownerId: cleanOwner,
          name: templateName.trim() || 'Custom Template',
          width: imgSize.w,
          height: imgSize.h,
          layerMode,
          audience,
          hasTransparency,
          slots,
          imageDataUrl: imageModified ? imageDataUrl : undefined,
        });
      } else {
        savedTemplate = await createCloudTemplate({
          ownerId: cleanOwner,
          name: templateName.trim() || 'Custom Template',
          width: imgSize.w,
          height: imgSize.h,
          layerMode,
          audience,
          hasTransparency,
          slots,
          imageDataUrl,
        });
      }

      await onTemplatesChanged();
      setEditingId(savedTemplate.id);
      setImageDataUrl(savedTemplate.imageUrl);
      setOriginalImageDataUrl(savedTemplate.imageUrl);
      setImageModified(false);
      setStatusMessage(`Published "${savedTemplate.name}" to cloud for all users.`);

      if (applyAfterSave && canApplyToStudio) {
        onSelectTemplate(savedTemplate);
        onClose();
      }
    } catch (err) {
      let readable = err instanceof Error ? err.message : 'Save failed.';
      try {
        const parsed = JSON.parse(readable);
        if (parsed?.error) readable = parsed.error;
      } catch {
        // Keep plain error message
      }
      setErrorMessage(readable);
      setStatusMessage(null);
    } finally {
      setBusy(false);
    }
  };

  const handleMigrateLocal = async () => {
    if (localUnmigrated.length === 0) return;
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(`Uploading ${localUnmigrated.length} existing templates to cloud…`);
    try {
      const count = await migrateLocalTemplatesToCloud(localUnmigrated);
      setLocalUnmigrated([]);
      await onTemplatesChanged();
      setStatusMessage(
        `Saved ${count} ${count === 1 ? 'template' : 'templates'} permanently to cloud for all users.`
      );
    } catch (err) {
      let readable = err instanceof Error ? err.message : 'Migration failed.';
      try {
        const parsed = JSON.parse(readable);
        if (parsed?.error) readable = parsed.error;
      } catch {
        // Keep plain error message
      }
      setErrorMessage(readable);
      setStatusMessage(null);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteTemplate = async (tpl: CustomTemplate) => {
    setBusy(true);
    setErrorMessage(null);
    try {
      await deleteCloudTemplate(tpl.id);
      if (editingId === tpl.id) resetEditor();
      await onTemplatesChanged();
      setStatusMessage(`Removed "${tpl.name}" from cloud.`);
    } catch (err) {
      let readable = err instanceof Error ? err.message : 'Delete failed.';
      try {
        const parsed = JSON.parse(readable);
        if (parsed?.error) readable = parsed.error;
      } catch {
        // Keep plain error message
      }
      setErrorMessage(readable);
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  // Admin Login Gate — only verified admin can upload/edit/delete shared cloud templates
  if (!authReady || adminChecking || !isAdmin) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-5 backdrop-blur-[2px]"
        role="dialog"
        aria-modal="true"
        aria-label="Admin Sign In"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="w-full max-w-[440px] rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-7 shadow-[0_24px_64px_rgba(17,17,16,0.18)]">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)]">
              <Lock className="h-4 w-4" strokeWidth={1.85} />
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[var(--border)] text-[var(--muted)] transition-colors duration-150 hover:border-[var(--ink)] hover:text-[var(--ink)]"
            >
              <X className="h-4 w-4" strokeWidth={1.85} />
            </button>
          </div>

          {!authReady || adminChecking ? (
            <p className="py-4 text-[14px] text-[var(--muted)]">
              {user ? 'Verifying admin access…' : 'Checking sign-in status…'}
            </p>
          ) : !user ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <h2 className="font-display text-[22px] font-semibold tracking-[-0.025em] text-[var(--ink)]">
                  Admin sign in
                </h2>
                <p className="text-[14px] leading-relaxed text-[var(--muted)]">
                  Only the site admin can upload, edit, or delete templates. Every published template saves to the cloud and appears for all users across deployments.
                </p>
              </div>
              {authError && (
                <p role="alert" className="text-[13px] font-medium text-[#b42318]">
                  {authError}
                </p>
              )}
              <button
                type="button"
                disabled={authBusy}
                onClick={signInWithGoogle}
                className="inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--ink)] px-5 text-[14px] font-medium text-white transition-opacity duration-150 hover:opacity-88 disabled:opacity-50"
              >
                {authBusy ? 'Signing in…' : 'Sign in with Google'}
              </button>
              <div className="space-y-1.5 text-center text-[12px] text-[var(--muted)]">
                <p>If nothing opens, allow popups for this site in your browser address bar.</p>
                {typeof window !== 'undefined' && window.self === window.top && (
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={() => {
                      void signInWithGoogleRedirect();
                    }}
                    className="cursor-pointer font-medium text-[var(--ink)] underline-offset-4 hover:underline disabled:opacity-50"
                  >
                    Try redirect sign-in instead
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <h2 className="font-display text-[22px] font-semibold tracking-[-0.025em] text-[var(--ink)]">
                  {adminError ? 'Unable to verify access' : 'Admin access required'}
                </h2>
                <p className="text-[14px] leading-relaxed text-[var(--muted)]">
                  {adminError
                    ? adminError
                    : `You're signed in as ${user.email ?? 'this account'}, which doesn't have admin access to manage shared templates. You can still browse and shoot with every published template.`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={adminChecking}
                  onClick={() => {
                    void recheckAdmin();
                  }}
                  className="inline-flex h-10 flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--ink)] px-4 text-[13px] font-medium text-white hover:opacity-88 disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.85} />
                  <span>{adminError ? 'Retry' : 'Check again'}</span>
                </button>
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={signOutUser}
                  className="inline-flex h-10 flex-1 cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 text-[13px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:opacity-50"
                >
                  <LogOut className="h-3.5 w-3.5" strokeWidth={1.85} />
                  <span>Sign out</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="h-10 cursor-pointer rounded-full border border-[var(--border)] px-5 text-[13px] font-medium text-[var(--ink)] hover:border-[var(--ink)]"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto bg-[var(--bg)]"
      role="dialog"
      aria-modal="true"
      aria-label="Custom Template Studio"
    >
      {/* Top Bar */}
      <div className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--bg)]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1260px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:gap-4 sm:px-6 sm:py-4">
          <div className="flex items-baseline gap-3">
            <h2 className="font-display text-[18px] font-semibold tracking-[-0.025em] text-[var(--ink)] sm:text-[20px]">
              Template Converter
            </h2>
            <span className="hidden text-[13px] text-[var(--muted)] md:inline">
              Turn any PNG, JPEG, or WebP frame into a reusable strip
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-2">
              <label
                htmlFor="tpl-owner-id"
                title="Use any short ID to reload your saved templates from any device"
                className="whitespace-nowrap text-[12px] font-medium text-[var(--muted)]"
              >
                Template ID
              </label>
              <input
                id="tpl-owner-id"
                type="text"
                value={ownerDraft}
                onChange={(e) => setOwnerDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleApplyOwnerId();
                }}
                placeholder="e.g. studio"
                title="Enter a personal ID to save and reload your templates"
                className="font-mono-num h-9 w-[132px] rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[13px] text-[var(--ink)] focus:border-[var(--ink)] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleApplyOwnerId}
                className="h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)]"
              >
                Load
              </button>
            </div>

            <button
              type="button"
              onClick={resetEditor}
              className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--ink)] bg-[var(--surface)] px-3.5 text-[12px] font-medium text-[var(--ink)] transition-colors duration-150 hover:bg-[var(--ink)] hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={2} />
              <span>New template</span>
            </button>

            <button
              type="button"
              onClick={signOutUser}
              title={`Signed in as ${user?.email ?? ''}`}
              className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12px] font-medium text-[var(--muted)] transition-colors duration-150 hover:border-[var(--ink)] hover:text-[var(--ink)]"
            >
              <LogOut className="h-3.5 w-3.5" strokeWidth={1.8} />
              <span>Sign out</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Template Converter"
              className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--ink)] px-4 text-[13px] font-medium text-white transition-opacity duration-150 hover:opacity-88"
            >
              <X className="h-3.5 w-3.5" strokeWidth={2} />
              <span>Done</span>
            </button>
          </div>
        </div>
      </div>

      <div className="mx-auto grid max-w-[1260px] grid-cols-1 gap-6 px-4 pt-5 pb-[max(2rem,env(safe-area-inset-bottom))] sm:gap-8 sm:px-6 sm:py-8 lg:grid-cols-[minmax(0,1fr)_390px]">
        {/* Left: Upload / Visual Slot Editor / Live Preview */}
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1">
              <button
                type="button"
                aria-pressed={editorMode === 'edit'}
                onClick={() => setEditorMode('edit')}
                className={`inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[7px] px-3 text-[12px] font-medium transition-colors duration-150 ${
                  editorMode === 'edit'
                    ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Edit boundaries</span>
              </button>
              <button
                type="button"
                aria-pressed={editorMode === 'preview'}
                disabled={!imageDataUrl}
                onClick={() => setEditorMode('preview')}
                className={`inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[7px] px-3 text-[12px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45 ${
                  editorMode === 'preview'
                    ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Eye className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Live preview</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              {hasCroppableMargin && editorMode === 'edit' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleCropToBounds}
                  className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--ink)] px-3.5 text-[12px] font-medium text-white transition-opacity duration-150 hover:opacity-88 disabled:opacity-50"
                >
                  <Crop className="h-3.5 w-3.5" strokeWidth={1.8} />
                  <span>Crop to boundary</span>
                </button>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={handleFileInput}
                className="hidden"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{imageDataUrl ? 'Replace image' : 'Choose image'}</span>
              </button>
              {imageDataUrl && (
                <button
                  type="button"
                  onClick={resetEditor}
                  className="h-9 cursor-pointer whitespace-nowrap rounded-full px-3 text-[12px] text-[var(--muted)] transition-colors duration-150 hover:text-[var(--ink)]"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDropActive(true);
            }}
            onDragLeave={() => setDropActive(false)}
            onDrop={handleDrop}
            className={`relative flex min-h-[300px] items-center justify-center rounded-[16px] border p-3 transition-colors duration-150 sm:min-h-[520px] sm:p-6 ${
              dropActive
                ? 'border-[var(--ink)] bg-[var(--surface)]'
                : 'border-[var(--border)] bg-[var(--surface-muted)]'
            }`}
          >
            {busy && (
              <div className="pointer-events-none absolute top-4 right-4 z-30 rounded-full bg-[var(--ink)] px-3.5 py-1.5 text-[12px] font-medium text-white shadow">
                Working…
              </div>
            )}

            {!imageDataUrl ? (
              <div className="flex max-w-[400px] flex-col items-center text-center">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--ink)]">
                  <Upload className="h-5 w-5" strokeWidth={1.6} />
                </div>
                <p className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink)]">
                  Drop any template image
                </p>
                <p className="mt-2 text-[14px] leading-relaxed text-[var(--muted)]">
                  Upload PNG, JPEG, or WebP—blank frames, transparent cutouts, or sample photobooth
                  strips with existing photos. We detect both the outer strip boundary and every
                  photo aperture automatically.
                </p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-6 inline-flex h-10 cursor-pointer items-center gap-2 rounded-full bg-[var(--ink)] px-5 text-[13px] font-medium text-white transition-opacity duration-150 hover:opacity-88"
                >
                  <Upload className="h-3.5 w-3.5" strokeWidth={1.8} />
                  <span>Select PNG, JPEG, or WebP</span>
                </button>
              </div>
            ) : editorMode === 'preview' ? (
              <canvas
                ref={previewCanvasRef}
                className="h-auto max-h-[72vh] w-auto max-w-full shadow-[0_20px_48px_rgba(17,17,16,0.16)]"
              />
            ) : (
              <div
                ref={stageRef}
                className="relative inline-block select-none shadow-[0_20px_48px_rgba(17,17,16,0.14)]"
                style={{
                  backgroundImage:
                    'linear-gradient(45deg, #e5e5e0 25%, transparent 25%), linear-gradient(-45deg, #e5e5e0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e5e5e0 75%), linear-gradient(-45deg, transparent 75%, #e5e5e0 75%)',
                  backgroundSize: '18px 18px',
                  backgroundPosition: '0 0, 0 9px, 9px -9px, -9px 0',
                  backgroundColor: '#f5f5f2',
                }}
              >
                <img
                  src={imageDataUrl}
                  alt={templateName || 'Uploaded template'}
                  draggable={false}
                  referrerPolicy="no-referrer"
                  className="block max-h-[70vh] w-auto max-w-full object-contain"
                />

                {/* Outer Detected Template Boundary Guide */}
                {showBoundsGuide && templateBounds && hasCroppableMargin && (
                  <div
                    style={{
                      left: `${templateBounds.x * 100}%`,
                      top: `${templateBounds.y * 100}%`,
                      width: `${templateBounds.w * 100}%`,
                      height: `${templateBounds.h * 100}%`,
                    }}
                    className="pointer-events-none absolute border-2 border-dashed border-[#d97706] shadow-[0_0_0_1px_rgba(255,255,255,0.65)]"
                  >
                    <span className="font-mono-num absolute -top-5 left-0 rounded bg-[#d97706] px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-white">
                      Template boundary
                    </span>
                  </div>
                )}

                {/* Detected / Editable Photo Placement Apertures */}
                {slots.map((slot, idx) => {
                  const active = slot.id === selectedSlotId;
                  return (
                    <div
                      key={slot.id}
                      onPointerDown={(e) => startSlotDrag(e, slot, 'move')}
                      style={{
                        left: `${slot.x * 100}%`,
                        top: `${slot.y * 100}%`,
                        width: `${slot.w * 100}%`,
                        height: `${slot.h * 100}%`,
                        transform: slot.rotation ? `rotate(${slot.rotation}deg)` : undefined,
                        borderRadius: `${Math.min(slot.radius * 0.35, 24)}px`,
                      }}
                      className={`absolute flex cursor-move items-center justify-center border-2 transition-colors duration-100 ${
                        active
                          ? 'z-10 border-[#0f62fe] bg-[#0f62fe]/15'
                          : 'border-white/95 bg-black/18 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.45)] hover:border-[#0f62fe]'
                      }`}
                    >
                      <span
                        className={`font-mono-num rounded px-1.5 py-0.5 text-[11px] font-medium ${
                          active ? 'bg-[#0f62fe] text-white' : 'bg-black/70 text-white'
                        }`}
                      >
                        #{idx + 1} · {slot.mode === 'duo' ? 'Duo' : slot.mode === 'left' ? 'L' : 'R'}
                        {(slot.zIndex ?? 0) > 0 ? ` · L${(slot.zIndex ?? 0) + 1}` : ''}
                      </span>

                      {active && (
                        <>
                          {/* 4 independent edge handles for 1px precision */}
                          <button
                            type="button"
                            aria-label={`Adjust top edge of slot ${idx + 1}`}
                            onPointerDown={(e) => startSlotDrag(e, slot, 'n')}
                            className="absolute -top-1.5 left-1/2 h-2.5 w-7 -translate-x-1/2 cursor-ns-resize rounded-full border border-white bg-[#0f62fe]"
                          />
                          <button
                            type="button"
                            aria-label={`Adjust bottom edge of slot ${idx + 1}`}
                            onPointerDown={(e) => startSlotDrag(e, slot, 's')}
                            className="absolute -bottom-1.5 left-1/2 h-2.5 w-7 -translate-x-1/2 cursor-ns-resize rounded-full border border-white bg-[#0f62fe]"
                          />
                          <button
                            type="button"
                            aria-label={`Adjust left edge of slot ${idx + 1}`}
                            onPointerDown={(e) => startSlotDrag(e, slot, 'w')}
                            className="absolute top-1/2 -left-1.5 h-7 w-2.5 -translate-y-1/2 cursor-ew-resize rounded-full border border-white bg-[#0f62fe]"
                          />
                          <button
                            type="button"
                            aria-label={`Adjust right edge of slot ${idx + 1}`}
                            onPointerDown={(e) => startSlotDrag(e, slot, 'e')}
                            className="absolute top-1/2 -right-1.5 h-7 w-2.5 -translate-y-1/2 cursor-ew-resize rounded-full border border-white bg-[#0f62fe]"
                          />
                        </>
                      )}

                      <button
                        type="button"
                        aria-label={`Resize slot ${idx + 1}`}
                        onPointerDown={(e) => startSlotDrag(e, slot, 'se')}
                        className="absolute -right-2 -bottom-2 h-4 w-4 cursor-nwse-resize rounded-full border-2 border-white bg-[#0f62fe] shadow"
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            {statusMessage ? (
              <p className="text-[13px] text-[var(--muted)]">{statusMessage}</p>
            ) : (
              <span />
            )}
            {imageDataUrl && editorMode === 'edit' && selectedSlotId && (
              <p className="text-[12px] text-[var(--muted)]">
                Tip: Arrow keys nudge · Shift+Arrow jumps faster
              </p>
            )}
          </div>
          {errorMessage && (
            <p className="px-1 text-[13px] font-medium text-[#b42318]">{errorMessage}</p>
          )}
        </div>

        {/* Right: Converter Inspector & Saved Library */}
        <aside className="flex flex-col gap-5 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-6">
          {imageDataUrl && (
            <>
              <div className="space-y-2.5">
                <p className="text-[12px] font-medium text-[var(--muted)]">1. Template details</p>
                <input
                  type="text"
                  maxLength={48}
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="Template name (e.g. Retro Stamp)"
                  className="h-10 w-full rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-[var(--ink)] focus:outline-none"
                />

                <div className="grid grid-cols-2 gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1">
                  <button
                    type="button"
                    aria-pressed={layerMode === 'background'}
                    onClick={() => setLayerMode('background')}
                    className={`h-9 cursor-pointer whitespace-nowrap rounded-[7px] text-[12px] font-medium transition-colors duration-150 ${
                      layerMode === 'background'
                        ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    Photos on top
                  </button>
                  <button
                    type="button"
                    aria-pressed={layerMode === 'overlay'}
                    onClick={() => setLayerMode('overlay')}
                    className={`h-9 cursor-pointer whitespace-nowrap rounded-[7px] text-[12px] font-medium transition-colors duration-150 ${
                      layerMode === 'overlay'
                        ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    Frame on top
                  </button>
                </div>

                <div className="space-y-1.5 pt-1">
                  <p className="text-[12px] font-medium text-[var(--muted)]">Template for</p>
                  <div className="grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1">
                    {(
                      [
                        { id: 'solo', label: 'Solo' },
                        { id: 'duo', label: 'Duo' },
                        { id: 'both', label: 'Both' },
                      ] as { id: TemplateAudience; label: string }[]
                    ).map((opt) => {
                      const active = audience === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setAudience(opt.id)}
                          className={`h-9 cursor-pointer whitespace-nowrap rounded-[7px] text-[12px] font-medium transition-colors duration-150 ${
                            active
                              ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                              : 'text-[var(--muted)] hover:text-[var(--ink)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                  {slots.length > 0 && (() => {
                    const b = getSlotShotBreakdown(slots);
                    return (
                      <p className="text-[11px] leading-snug text-[var(--muted)]">
                        {audience === 'duo'
                          ? b.duoClicks < b.totalSlots
                            ? `${b.duoClicks} ${b.duoClicks === 1 ? 'click' : 'clicks'} per person · ${b.totalSlots} combined photos (${b.leftCount}L / ${b.rightCount}R${b.duoCount > 0 ? ` / ${b.duoCount}D` : ''})`
                            : `${b.duoClicks} ${b.duoClicks === 1 ? 'click' : 'clicks'} per person`
                          : audience === 'solo'
                            ? `${b.soloClicks} ${b.soloClicks === 1 ? 'click' : 'clicks'} total`
                            : b.duoClicks < b.soloClicks
                              ? `${b.duoClicks} clicks in Duo (${b.totalSlots} combined) · ${b.soloClicks} clicks in Solo`
                              : `${b.soloClicks} ${b.soloClicks === 1 ? 'click' : 'clicks'} per shoot`}
                      </p>
                    );
                  })()}
                </div>
              </div>

              {/* Boundary & Photo Detection Tools */}
              <div className="space-y-2 border-t border-[var(--border)] pt-4">
                <div className="flex items-center justify-between">
                  <p className="text-[12px] font-medium text-[var(--muted)]">
                    2. Boundaries &amp; cutouts
                  </p>
                  <button
                    type="button"
                    onClick={handleAddSlot}
                    className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap text-[12px] font-medium text-[var(--ink)] underline-offset-4 hover:underline"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                    <span>Add slot</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleRedetect}
                    className="inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-[9px] border border-[var(--border)] bg-[var(--bg)] px-3 text-[12px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>Re-analyze boundaries &amp; photos</span>
                  </button>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={busy || slots.length === 0}
                      onClick={handleSnapEdges}
                      className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-[9px] border border-[var(--border)] bg-[var(--bg)] px-2 text-[11px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:opacity-50"
                    >
                      <Magnet className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>Snap to edges</span>
                    </button>

                    <button
                      type="button"
                      disabled={busy || !hasCroppableMargin}
                      onClick={handleCropToBounds}
                      className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-[9px] border border-[var(--border)] bg-[var(--bg)] px-2 text-[11px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:opacity-45"
                    >
                      <Crop className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>Crop boundary</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={busy || slots.length === 0}
                      onClick={handlePunchColor}
                      title="Make matching solid color inside each slot transparent"
                      className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-[9px] border border-[var(--border)] bg-[var(--bg)] px-2 text-[11px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:opacity-50"
                    >
                      <Eraser className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>Clear box color</span>
                    </button>

                    <button
                      type="button"
                      disabled={busy || slots.length === 0}
                      onClick={handlePunchExact}
                      title="Cut exact slot rectangles out of the image"
                      className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-[9px] border border-[var(--border)] bg-[var(--bg)] px-2 text-[11px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:opacity-50"
                    >
                      <Scissors className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>Cut exact holes</span>
                    </button>
                  </div>

                  {hasCroppableMargin && (
                    <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[12px] text-[var(--muted)]">
                      <input
                        type="checkbox"
                        checked={showBoundsGuide}
                        onChange={(e) => setShowBoundsGuide(e.target.checked)}
                        className="h-3.5 w-3.5 cursor-pointer accent-[var(--ink)]"
                      />
                      <span>Show detected outer boundary guide</span>
                    </label>
                  )}

                  {imageModified && originalImageDataUrl && imageDataUrl !== originalImageDataUrl && (
                    <button
                      type="button"
                      onClick={handleRestoreOriginal}
                      className="cursor-pointer text-left text-[12px] text-[var(--muted)] hover:text-[var(--ink)] hover:underline underline-offset-4"
                    >
                      Undo crop/cutout &amp; restore original
                    </button>
                  )}
                </div>
              </div>

              {/* Selected Slot Editor */}
              {selectedSlot && (
                <div className="space-y-3 border-t border-[var(--border)] pt-4">
                  <div className="flex items-center justify-between">
                    <p className="text-[12px] font-medium text-[var(--muted)]">
                      3. Slot #{slots.findIndex((s) => s.id === selectedSlot.id) + 1} of{' '}
                      {slots.length}
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleDuplicateSelected}
                        title="Duplicate slot"
                        className="cursor-pointer rounded p-1 text-[var(--muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)]"
                      >
                        <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSlot(selectedSlot.id)}
                        title="Delete slot"
                        className="cursor-pointer rounded p-1 text-[var(--muted)] hover:bg-[#fef2f2] hover:text-[#b42318]"
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>

                  {/* Exact geometry readouts */}
                  <div className="font-mono-num grid grid-cols-4 gap-1.5 rounded-[8px] bg-[var(--bg)] px-2.5 py-2 text-[11px] text-[var(--muted)]">
                    <span>X {Math.round(selectedSlot.x * 100)}%</span>
                    <span>Y {Math.round(selectedSlot.y * 100)}%</span>
                    <span>W {Math.round(selectedSlot.w * 100)}%</span>
                    <span>H {Math.round(selectedSlot.h * 100)}%</span>
                  </div>

                  <div className="grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1">
                    {([
                      { id: 'duo', label: 'Duo' },
                      { id: 'left', label: 'Left only' },
                      { id: 'right', label: 'Right only' },
                    ] as { id: TemplateSlotMode; label: string }[]).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={selectedSlot.mode === item.id}
                        onClick={() => updateSelectedSlot({ mode: item.id })}
                        className={`h-9 cursor-pointer whitespace-nowrap rounded-[7px] text-[12px] font-medium transition-colors duration-150 ${
                          selectedSlot.mode === item.id
                            ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                            : 'text-[var(--muted)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>

                  <div className="space-y-2">
                    <label className="flex items-center justify-between text-[12px] text-[var(--muted)]">
                      <span>Corner radius</span>
                      <span className="font-mono-num text-[var(--ink)]">{selectedSlot.radius}px</span>
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={64}
                      value={selectedSlot.radius}
                      onChange={(e) => updateSelectedSlot({ radius: Number(e.target.value) })}
                      className="w-full accent-[var(--ink)]"
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="flex items-center justify-between text-[12px] text-[var(--muted)]">
                      <span>Tilt angle</span>
                      <span className="font-mono-num text-[var(--ink)]">{selectedSlot.rotation}°</span>
                    </label>
                    <input
                      type="range"
                      min={-30}
                      max={30}
                      step={0.5}
                      value={selectedSlot.rotation}
                      onChange={(e) => updateSelectedSlot({ rotation: Number(e.target.value) })}
                      className="w-full accent-[var(--ink)]"
                    />
                  </div>

                  {/* Stacking Order for Overlapping Strips */}
                  <div className="space-y-2 border-t border-[var(--border)] pt-3">
                    <p className="text-[12px] font-medium text-[var(--muted)]">Overlap layer</p>
                    <div className="grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1">
                      {[
                        { z: 0, label: 'Back' },
                        { z: 1, label: 'Front' },
                        { z: 2, label: 'Top' },
                      ].map((item) => {
                        const active = (selectedSlot.zIndex ?? 0) === item.z;
                        return (
                          <button
                            key={item.z}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              updateSelectedSlot({
                                zIndex: item.z,
                                borderPad:
                                  item.z > 0 && (!selectedSlot.borderPad || selectedSlot.borderPad === 0)
                                    ? 0.12
                                    : selectedSlot.borderPad,
                              })
                            }
                            className={`h-9 cursor-pointer whitespace-nowrap rounded-[7px] text-[12px] font-medium transition-colors duration-150 ${
                              active
                                ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                                : 'text-[var(--muted)] hover:text-[var(--ink)]'
                            }`}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>

                    {(selectedSlot.zIndex ?? 0) > 0 && (
                      <div className="space-y-1.5 pt-1">
                        <label className="flex items-center justify-between text-[12px] text-[var(--muted)]">
                          <span>Frame border guard</span>
                          <span className="font-mono-num text-[var(--ink)]">
                            {Math.round((selectedSlot.borderPad ?? 0.12) * 100)}%
                          </span>
                        </label>
                        <input
                          type="range"
                          min={0}
                          max={32}
                          step={1}
                          value={Math.round((selectedSlot.borderPad ?? 0.12) * 100)}
                          onChange={(e) =>
                            updateSelectedSlot({
                              borderPad: Number((Number(e.target.value) / 100).toFixed(3)),
                            })
                          }
                          className="w-full accent-[var(--ink)]"
                        />
                        <p className="text-[11px] leading-snug text-[var(--muted)]">
                          Keeps this front strip&apos;s frame border crisp so back photos stay hidden underneath.
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Save Actions */}
              <div className="flex flex-col gap-2 border-t border-[var(--border)] pt-4">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleSaveTemplate(canApplyToStudio)}
                  className="inline-flex h-10 w-full cursor-pointer items-center justify-center rounded-full bg-[var(--ink)] px-4 text-[13px] font-medium text-white transition-opacity duration-150 hover:opacity-88 disabled:opacity-50"
                >
                  {busy
                    ? 'Working…'
                    : editingId
                      ? canApplyToStudio
                        ? 'Update & use in Studio'
                        : 'Update template'
                      : canApplyToStudio
                        ? `Save & use (${sanitizeIdInput(ownerDraft) || ownerId})`
                        : `Save template (${sanitizeIdInput(ownerDraft) || ownerId})`}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={resetEditor}
                  className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 text-[12px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                  <span>Add another template</span>
                </button>
              </div>
            </>
          )}

          {/* Saved Library — all uploaded templates are available to users */}
          <div className={`space-y-3 ${imageDataUrl ? 'border-t border-[var(--border)] pt-4' : ''}`}>
            {localUnmigrated.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={handleMigrateLocal}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-[var(--ink)] bg-[var(--bg)] px-3 py-2.5 text-[12px] font-medium text-[var(--ink)] transition-colors duration-150 hover:bg-[var(--ink)] hover:text-white disabled:opacity-50"
              >
                <CloudUpload className="h-3.5 w-3.5" strokeWidth={2} />
                <span>
                  Import {localUnmigrated.length} existing{' '}
                  {localUnmigrated.length === 1 ? 'template' : 'templates'} to cloud
                </span>
              </button>
            )}

            <div className="flex items-center justify-between gap-2">
              <p className="text-[12px] font-medium text-[var(--muted)]">
                Published in cloud (all users)
              </p>
              <div className="flex items-center gap-2">
                <span className="font-mono-num text-[11px] text-[var(--muted)]">
                  {templates.length} {templates.length === 1 ? 'template' : 'templates'}
                </span>
                {imageDataUrl && (
                  <button
                    type="button"
                    onClick={resetEditor}
                    className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:border-[var(--ink)]"
                  >
                    <Plus className="h-3 w-3" strokeWidth={2} />
                    <span>Add</span>
                  </button>
                )}
              </div>
            </div>

            {loading ? (
              <p className="py-4 text-[13px] text-[var(--muted)]">Loading templates…</p>
            ) : templates.length === 0 ? (
              <p className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] p-4 text-[13px] leading-relaxed text-[var(--muted)]">
                No templates uploaded yet. Upload any PNG, JPEG, or WebP frame or sample strip to
                detect its boundaries and make it available for everyone.
              </p>
            ) : (
              <div className="flex max-h-[300px] flex-col gap-2 overflow-y-auto pr-1">
                {templates.map((tpl) => {
                  const isEditing = editingId === tpl.id;
                  return (
                    <div
                      key={tpl.id}
                      className={`flex items-center gap-3 rounded-[10px] border p-2 transition-colors duration-150 ${
                        isEditing
                          ? 'border-[var(--ink)] bg-[var(--surface-muted)]'
                          : 'border-[var(--border)] bg-[var(--bg)]'
                      }`}
                    >
                      <img
                        src={tpl.imageUrl}
                        alt={tpl.name}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="h-14 w-10 shrink-0 rounded-[4px] border border-[var(--border)] bg-white object-contain"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium text-[var(--ink)]">
                          {tpl.name}
                        </p>
                        <p className="text-[11px] text-[var(--muted)]">
                          {getTemplateClickLabel(tpl)} ·{' '}
                          {getAudienceLabel(getTemplateAudience(tpl))} ·{' '}
                          {tpl.layerMode === 'overlay' ? 'Overlay' : 'Background'}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {canApplyToStudio && (
                          <button
                            type="button"
                            onClick={() => {
                              onSelectTemplate(tpl);
                              onClose();
                            }}
                            className="h-8 cursor-pointer whitespace-nowrap rounded-full bg-[var(--ink)] px-3 text-[11px] font-medium text-white hover:opacity-88"
                          >
                            Use
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleEditExisting(tpl)}
                          className="h-8 cursor-pointer whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[11px] font-medium text-[var(--ink)] hover:border-[var(--ink)]"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${tpl.name}`}
                          onClick={() => handleDeleteTemplate(tpl)}
                          className="cursor-pointer rounded p-1.5 text-[var(--muted)] hover:bg-[#fef2f2] hover:text-[#b42318]"
                        >
                          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
