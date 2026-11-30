import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { MAX_CHAT_ATTACHMENTS, type FamilySpec } from "@family/spec-core";
import type { ChatTarget, ModelNote } from "../lib/annotations";
import { targetFromNote } from "../lib/annotations";
import { uploadDocument, type UploadedDocument } from "../lib/api";
import { shrinkImageForUpload } from "../lib/image-resize";
import { useI18n } from "../lib/i18n";
import { useStudio } from "./StudioContext";

interface UseDesignAttachmentsOptions {
  running: boolean;
  sendPrompt: (
    text: string,
    specOverride?: FamilySpec,
    options?: { fresh?: boolean; targets?: ChatTarget[]; noteIds?: string[] },
  ) => Promise<void>;
  setMobileTab: Dispatch<SetStateAction<"chat" | "viewer" | "params">>;
}

export function useDesignAttachments({
  running,
  sendPrompt,
  setMobileTab,
}: UseDesignAttachmentsOptions) {
  const { t, formatNumber } = useI18n();
  const { state, dispatch } = useStudio();
  const { modelNotes } = state;
  const [attachments, setAttachmentsState] = useState<UploadedDocument[]>([]);
  const [uploading, setUploading] = useState(false);
  // A paste and a file-picker drop can land in the same tick; the ref keeps the
  // remaining slots correct without waiting for a re-render.
  const attachmentsRef = useRef<UploadedDocument[]>([]);
  attachmentsRef.current = attachments;

  const updateAttachments = (next: UploadedDocument[]) => {
    attachmentsRef.current = next;
    setAttachmentsState(next);
  };

  const handleAttach = async (files: File[]) => {
    if (files.length === 0) return;

    // Reject outright instead of uploading files the server would drop: the user has
    // to see that the extras were not sent. The limit is shared with the server.
    const room = MAX_CHAT_ATTACHMENTS - attachmentsRef.current.length;
    if (files.length > room) {
      dispatch({
        type: "PUSH_ENTRY",
        entry: {
          role: "agent",
          text: t.appAttachTooMany(
            formatNumber(MAX_CHAT_ATTACHMENTS),
            formatNumber(files.length),
            formatNumber(Math.max(0, room)),
          ),
          tone: "error",
        },
      });
      if (room <= 0) return;
    }
    const accepted = files.slice(0, Math.max(0, room));

    setUploading(true);
    try {
      const uploaded: UploadedDocument[] = [];
      for (const file of accepted) {
        uploaded.push(await uploadDocument(await shrinkImageForUpload(file)));
      }
      updateAttachments([...attachmentsRef.current, ...uploaded].slice(0, MAX_CHAT_ATTACHMENTS));
    } catch (error) {
      dispatch({
        type: "PUSH_ENTRY",
        entry: {
          role: "agent",
          text: t.appAttachFailed(error instanceof Error ? error.message : String(error)),
          tone: "error",
        },
      });
    } finally {
      setUploading(false);
    }
  };

  const handleRemoveAttachment = (index: number) => {
    updateAttachments(attachmentsRef.current.filter((_, idx) => idx !== index));
  };

  const clearAttachments = () => updateAttachments([]);

  const handleSendPartsToChat = (incoming: ChatTarget[]) => {
    dispatch({ type: "ADD_CHAT_TARGETS", targets: incoming });
    setMobileTab("chat");
  };

  const handleRemoveTarget = (index: number) => {
    dispatch({ type: "REMOVE_CHAT_TARGET", index });
  };

  const sendNotesToAgent = (notes: ModelNote[]) => {
    if (notes.length === 0 || running) return;
    const text =
      notes.length === 1
        ? t.appSendNotePrompt(notes[0].text)
        : t.appSendAllNotesPrompt(formatNumber(notes.length));
    void sendPrompt(text, undefined, {
      targets: notes.map(targetFromNote),
      noteIds: notes.map((note) => note.id),
    });
    setMobileTab("chat");
  };

  const handleSendNote = (note: ModelNote) => sendNotesToAgent([note]);

  const handleSendAllNotes = () => {
    sendNotesToAgent(modelNotes.filter((note) => note.status !== "resolved"));
  };

  return {
    attachments,
    uploading,
    clearAttachments,
    handleAttach,
    handleRemoveAttachment,
    handleSendPartsToChat,
    handleRemoveTarget,
    handleSendNote,
    handleSendAllNotes,
  };
}
