import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { analyzeSpec, migrateSpec, type FamilySpec } from "@family/spec-core";
import {
  createLibraryGroup,
  deleteLibraryGroup,
  deleteSavedModel,
  emptyTrash,
  fetchLibraryGroups,
  fetchModelHistory,
  fetchModelRevision,
  fetchSavedModelDetail,
  fetchSavedModels,
  fetchTrash,
  moveModelToGroup,
  purgeTrashedModel,
  renameLibraryGroup,
  renameModel,
  restoreTrashedModel,
  saveModel,
  uploadModelThumbnail,
  type LibraryGroupSummary,
  type SavedModelMeta,
  type SavedModelRevision,
  type TrashItem,
} from "../lib/api";
import { ALL_GROUPS, UNGROUPED, groupKey, readLibraryState } from "../lib/library";
import { useI18n } from "../lib/i18n";
import { useStudio } from "./StudioContext";
import { newId, type ThumbJob, type ToastState } from "./types";

interface UseLibraryOptions {
  viewerCaptureRef: MutableRefObject<(() => string | null) | null>;
  setToast: Dispatch<SetStateAction<ToastState | null>>;
  /**
   * Runs `action` now, or — when the agent is still building — only after the user
   * confirms stopping it. Opening or resetting a family mid-run would otherwise let the
   * late result land on the wrong family.
   */
  guardSwitch: (action: () => void) => void;
}

export function useLibrary({ viewerCaptureRef, setToast, guardSwitch }: UseLibraryOptions) {
  const { t, formatDateTime } = useI18n();
  const { state, dispatch } = useStudio();
  const { spec, entries, modelNotes, currentModelId } = state;
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [savedList, setSavedList] = useState<SavedModelMeta[]>([]);
  const [libraryGroups, setLibraryGroups] = useState<LibraryGroupSummary[]>([]);
  const [libraryGroup, setLibraryGroup] = useState(() => readLibraryState().group);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [trashItems, setTrashItems] = useState<TrashItem[]>([]);
  const [thumbJob, setThumbJob] = useState<ThumbJob | null>(null);
  const thumbCaptureRef = useRef<(() => string | null) | null>(null);
  const thumbStartedRef = useRef(false);
  const thumbAbortRef = useRef(false);
  const refreshSeqRef = useRef(0);
  const [historyModelId, setHistoryModelId] = useState<string | null>(null);
  const [revisions, setRevisions] = useState<SavedModelRevision[]>([]);
  const [historyKeep, setHistoryKeep] = useState(20);
  const [revisionsLoading, setRevisionsLoading] = useState(false);

  const captureThumbnail = (): string | undefined => {
    try {
      return viewerCaptureRef.current?.() ?? undefined;
    } catch {
      return undefined;
    }
  };

  const activeSaveGroup = () => (libraryGroup === ALL_GROUPS ? UNGROUPED : libraryGroup);

  const refreshLibrary = async () => {
    const seq = ++refreshSeqRef.current;
    setLibraryLoading(true);
    try {
      const [models, snapshot, trash] = await Promise.all([
        fetchSavedModels(),
        fetchLibraryGroups(),
        fetchTrash(),
      ]);
      if (seq !== refreshSeqRef.current) return;
      setSavedList(models);
      setLibraryGroups(snapshot.groups);
      setTrashItems(trash.items);
      setLibraryGroup((current) => {
        if (current === ALL_GROUPS || current === UNGROUPED) return current;
        return snapshot.groups.some((group) => group.name === current) ? current : ALL_GROUPS;
      });
    } finally {
      if (seq === refreshSeqRef.current) setLibraryLoading(false);
    }
  };

  const handleOpenLibrary = async () => {
    setLibraryOpen(true);
    setHistoryModelId(null);
    await refreshLibrary();
  };

  useEffect(() => {
    if (!libraryOpen) {
      thumbAbortRef.current = true;
      thumbStartedRef.current = false;
      setThumbJob(null);
      return;
    }
    if (thumbStartedRef.current || libraryLoading) return;

    const missing = savedList.filter((item) => !item.thumbUrl);
    if (missing.length === 0) return;

    let cancelled = false;
    // Let the library modal render its cards before mounting an offscreen WebGL thumbnail renderer.
    const startTimer = window.setTimeout(() => {
      if (cancelled || thumbStartedRef.current) return;
      thumbStartedRef.current = true;
      thumbAbortRef.current = false;

      const captureJob = (job: ThumbJob) =>
        new Promise<string | null>((resolve) => {
          thumbCaptureRef.current = null;
          setThumbJob(job);
          const startedAt = Date.now();
          let timer = 0;
          let done = false;
          const finish = (value: string | null) => {
            if (done) return;
            done = true;
            window.clearTimeout(timer);
            resolve(value);
          };
          const tick = () => {
            if (thumbAbortRef.current) {
              finish(null);
              return;
            }
            const image = thumbCaptureRef.current?.() ?? null;
            if (image) {
              finish(image);
              return;
            }
            if (Date.now() - startedAt > 6000) {
              finish(null);
              return;
            }
            timer = window.setTimeout(tick, 250);
          };
          timer = window.setTimeout(tick, 150);
        });

      void (async () => {
        for (const item of missing) {
          if (thumbAbortRef.current) break;
          const detail = await fetchSavedModelDetail(item.id).catch(() => null);
          const savedSpec = detail?.spec;
          if (!savedSpec) continue;

          let thumbAnalysis;
          try {
            thumbAnalysis = analyzeSpec(savedSpec);
          } catch {
            continue;
          }
          if (!thumbAnalysis.model) continue;

          const image = await captureJob({
            id: item.id,
            model: thumbAnalysis.model,
            parameters: savedSpec.parameters ?? [],
            materials: savedSpec.materials ?? [],
          });
          if (thumbAbortRef.current) break;

          if (image) {
            try {
              await uploadModelThumbnail(item.id, image);
              const thumbUrl = `/api/models/${encodeURIComponent(item.id)}/thumb?t=${Date.now()}`;
              setSavedList((current) =>
                current.map((entry) => (entry.id === item.id ? { ...entry, thumbUrl } : entry)),
              );
            } catch {
              /* a failed preview must not block the library */
            }
          }
          setThumbJob(null);
          await new Promise((resolve) => window.setTimeout(resolve, 50));
        }
        setThumbJob(null);
      })();
    }, 450);

    return () => {
      cancelled = true;
      window.clearTimeout(startTimer);
    };
  }, [libraryOpen, libraryLoading, savedList]);

  const handleSaveModel = async () => {
    if (!spec) return;
    try {
      const res = await saveModel({
        id: currentModelId || undefined,
        name: spec.name,
        spec,
        entries,
        annotations: modelNotes,
        ...(currentModelId ? {} : { group: activeSaveGroup() }),
        thumbnail: captureThumbnail(),
      });
      if (res.ok && res.id) {
        dispatch({ type: "SET_CURRENT_MODEL_ID", id: res.id });
        setToast({ text: t.appSaveDone, sub: `ID: ${res.id}`, tone: "ok" });
        if (libraryOpen) void refreshLibrary();
      }
    } catch (error) {
      setToast({
        text: t.appSaveFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const handleSaveModelAs = async () => {
    if (!spec) return;
    const entered = window.prompt(t.appSaveAsPrompt, `${spec.name} copy`);
    const name = entered?.trim();
    if (!name) return;

    try {
      const copySpec: FamilySpec = { ...spec, name };
      const res = await saveModel({
        name,
        spec: copySpec,
        entries,
        annotations: modelNotes,
        group: activeSaveGroup(),
        thumbnail: captureThumbnail(),
      });
      if (res.ok && res.id) {
        dispatch({ type: "APPLY_SPEC", spec: copySpec });
        dispatch({ type: "SET_CURRENT_MODEL_ID", id: res.id });
        setToast({ text: t.appSaveAsDone, sub: t.appSaveAsSub(name), tone: "ok" });
        if (libraryOpen) void refreshLibrary();
      }
    } catch (error) {
      setToast({
        text: t.appSaveFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const handleCreateGroup = async (name: string) => {
    try {
      const result = await createLibraryGroup(name);
      setLibraryGroups(result.groups ?? []);
      setLibraryGroup(result.name);
      setToast({ text: t.appGroupCreated(result.name), tone: "ok" });
    } catch (error) {
      setToast({
        text: t.appGroupCreateFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const handleRenameGroup = async (from: string, to: string) => {
    try {
      thumbAbortRef.current = true;
      const result = await renameLibraryGroup(from, to);
      refreshSeqRef.current += 1;
      const previousKey = groupKey(result.previous ?? from);
      const nextName = result.name ?? to;
      setLibraryGroups(result.groups ?? []);
      setSavedList((current) =>
        current.map((item) =>
          groupKey(item.group ?? "") === previousKey ? { ...item, group: nextName } : item,
        ),
      );
      if (groupKey(libraryGroup) === previousKey) setLibraryGroup(nextName);
      setToast({ text: t.appGroupRenamed(nextName), tone: "ok" });
      await refreshLibrary();
    } catch (error) {
      setToast({
        text: t.appGroupRenameFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const handleDeleteGroup = async (name: string) => {
    try {
      thumbAbortRef.current = true;
      const result = await deleteLibraryGroup(name);
      refreshSeqRef.current += 1;
      const targetKey = groupKey(name);
      setLibraryGroups(result.groups ?? []);
      setSavedList((current) =>
        current.map((item) =>
          groupKey(item.group ?? "") === targetKey ? { ...item, group: "" } : item,
        ),
      );
      if (groupKey(libraryGroup) === targetKey) setLibraryGroup(ALL_GROUPS);
      setToast({ text: t.appGroupDeleted(name), sub: t.appGroupDeletedSub, tone: "ok" });
      await refreshLibrary();
    } catch (error) {
      setToast({
        text: t.appGroupDeleteFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const handleMoveModel = async (id: string, group: string) => {
    try {
      await moveModelToGroup(id, group);
      setSavedList((current) =>
        current.map((item) => (item.id === id ? { ...item, group } : item)),
      );
      const snapshot = await fetchLibraryGroups();
      setLibraryGroups(snapshot.groups);
      setToast({
        text: group ? t.appMovedToGroup(group) : t.appMovedToUngrouped,
        tone: "ok",
      });
    } catch (error) {
      setToast({
        text: t.appMoveFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const handleOpenHistory = async (id: string) => {
    setHistoryModelId(id);
    setRevisionsLoading(true);
    const history = await fetchModelHistory(id);
    setRevisions(history.revisions);
    setHistoryKeep(history.keep);
    setRevisionsLoading(false);
  };

  const restoreRevisionNow = async (stamp: string) => {
    if (!historyModelId) return;
    const revision = await fetchModelRevision(historyModelId, stamp);
    if (!revision?.spec) {
      setToast({ text: t.appRevisionUnreadable, tone: "error" });
      return;
    }
    const migratedSpec = migrateSpec(revision.spec).spec as unknown as FamilySpec;
    dispatch({
      type: "LOAD_FAMILY",
      spec: migratedSpec,
      modelId: historyModelId,
      annotations: Array.isArray(revision.annotations) ? revision.annotations : [],
    });
    setHistoryModelId(null);
    setLibraryOpen(false);
    setToast({
      text: t.appRevisionRestored,
      sub: formatDateTime(revision.savedAt),
      tone: "ok",
    });
  };

  const loadModelNow = async (id: string) => {
    try {
      const detail = await fetchSavedModelDetail(id);
      if (detail && detail.spec) {
        const migratedSpec = migrateSpec(detail.spec).spec as unknown as FamilySpec;
        const nextEntries =
          Array.isArray(detail.entries) && detail.entries.length > 0
            ? detail.entries
            : [
                {
                  id: newId(),
                  role: "agent" as const,
                  text: t.appModelReloaded(migratedSpec.name),
                },
              ];
        dispatch({
          type: "LOAD_FAMILY",
          spec: migratedSpec,
          modelId: detail.id,
          annotations: Array.isArray(detail.annotations) ? detail.annotations : [],
          entries: nextEntries,
        });
        setLibraryOpen(false);
        setToast({ text: t.appModelOpened(detail.name), tone: "ok" });
      }
    } catch (error) {
      setToast({
        text: t.appModelOpenFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const handleRenameModel = async (id: string, name: string) => {
    const item = savedList.find((entry) => entry.id === id);
    if (!item || !name.trim()) return;

    try {
      const result = await renameModel(id, name.trim());
      const renamed = result.name ?? name.trim();

      setSavedList((current) =>
        current.map((entry) => (entry.id === id ? { ...entry, name: renamed } : entry)),
      );

      dispatch({
        type: "RENAME_ACTIVE_MODEL",
        modelId: id,
        name: renamed,
        previousListName: item.name,
      });

      setToast({ text: t.appModelRenamed, tone: "ok" });
    } catch (error) {
      setToast({
        text: t.appModelRenameFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const handleDeleteModel = async (id: string) => {
    if (!window.confirm(t.confirmTrash)) return;
    try {
      const removed = await deleteSavedModel(id);
      setSavedList((curr) => curr.filter((item) => item.id !== id));
      const trash = await fetchTrash();
      setTrashItems(trash.items);
      setLibraryGroups((current) =>
        current.map((group) => ({
          ...group,
          count: Math.max(
            0,
            group.count - (savedList.find((item) => item.id === id)?.group === group.name ? 1 : 0),
          ),
        })),
      );
      if (currentModelId === id) {
        dispatch({ type: "CLEAR_MODEL_LINK" });
      }
      setToast({
        text: t.trashMoved,
        tone: "ok",
        action: { label: t.undoTrash, onClick: () => void handleRestoreTrash(removed.key) },
      });
    } catch (error) {
      setToast({
        text: t.appDeleteFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const handleRestoreTrash = async (key: string) => {
    try {
      await restoreTrashedModel(key);
      await refreshLibrary();
      setToast({ text: t.trashRestored, tone: "ok" });
    } catch (error) {
      setToast({
        text: t.appRestoreFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const handlePurgeTrash = async (key: string) => {
    try {
      await purgeTrashedModel(key);
      await refreshLibrary();
      setToast({ text: t.trashPurged, tone: "ok" });
    } catch (error) {
      setToast({
        text: t.appPurgeFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const handleEmptyTrash = async () => {
    try {
      await emptyTrash();
      await refreshLibrary();
      setToast({ text: t.trashEmptied, tone: "ok" });
    } catch (error) {
      setToast({
        text: t.appEmptyTrashFailed(error instanceof Error ? error.message : String(error)),
        tone: "error",
      });
    }
  };

  const newModelNow = () => {
    if (spec && !window.confirm(t.appConfirmNewModel)) return;
    dispatch({
      type: "RESET_SESSION",
      greetingEntry: { id: "seed", role: "agent", text: t.appChatGreeting },
    });
  };

  const handleNewModel = () => guardSwitch(newModelNow);
  const handleLoadModel = (id: string) => guardSwitch(() => void loadModelNow(id));
  const handleRestoreRevision = (stamp: string) =>
    guardSwitch(() => void restoreRevisionNow(stamp));

  return {
    libraryOpen,
    setLibraryOpen,
    savedList,
    libraryGroups,
    libraryGroup,
    setLibraryGroup,
    libraryLoading,
    trashItems,
    thumbJob,
    thumbCaptureRef,
    historyModelId,
    setHistoryModelId,
    revisions,
    historyKeep,
    revisionsLoading,
    handleOpenLibrary,
    handleSaveModel,
    handleSaveModelAs,
    handleCreateGroup,
    handleRenameGroup,
    handleDeleteGroup,
    handleMoveModel,
    handleOpenHistory,
    handleRestoreRevision,
    handleLoadModel,
    handleRenameModel,
    handleDeleteModel,
    handleRestoreTrash,
    handlePurgeTrash,
    handleEmptyTrash,
    handleNewModel,
  };
}
