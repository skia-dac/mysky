import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useLabels } from '@/hooks/useLabels';
import { useSubjects } from '@/hooks/useSubjects';
import { useUnsavedGuard } from '@/hooks/useUnsavedGuard';
import {
  createNote,
  deleteNote,
  getNote,
  NOTE_CONTENT_MAX,
  saveNoteContent,
  setNoteFavorite,
  updateNote,
  type Note,
} from '@/modules/productivity';
import { subscribeToChanges, useDb } from '@/shared/db';
import { AppError, userMessageKey } from '@/shared/errors';
import { formatShortDate } from '@/shared/format';
import { logger } from '@/shared/logger';
import { showError, showToast } from '@/shared/ui';

export type NoteParams = {
  id: string;
  subjectId?: string;
  courseSeriesId?: string;
  courseDate?: string;
  categoryId?: string;
};

type Snapshot = { title: string; content: string };

/**
 * Le contenu d'une note ouverte : lecture, enregistrement automatique, version modifiée ailleurs,
 * suppression. L'écran ne fait que l'afficher.
 */
export function useNoteDraft(params: NoteParams) {
  const { t } = useTranslation();
  const labels = useLabels();
  const db = useDb();
  const isNew = params.id === 'new';
  const { byId } = useSubjects();

  const [noteId, setNoteIdState] = useState<string | null>(isNew ? null : params.id);
  // Id lu de façon synchrone par l'autosave (l'état React arrive trop tard sous frappe rapide).
  const noteIdRef = useRef<string | null>(isNew ? null : params.id);
  const setNoteId = (id: string | null) => {
    noteIdRef.current = id;
    setNoteIdState(id);
  };
  /** Création en cours : les enregistrements suivants l'attendent au lieu de recréer une note. */
  const creating = useRef<Promise<string> | null>(null);
  // Lecture d'une note existante : en cours, en échec (avec « Réessayer »), introuvable, ou prête.
  const [loadState, setLoadState] = useState<'loading' | 'error' | 'missing' | 'ready'>(
    isNew ? 'ready' : 'loading',
  );
  const [reloadKey, setReloadKey] = useState(0);
  /**
   * Dernière version enregistrée (ou lue) du titre et du texte. `null` : rien n'est encore
   * enregistré, ou la note n'a pas pu être lue, et rien ne doit alors être écrit à sa place.
   */
  const persisted = useRef<Snapshot | null>(null);
  /** Compte les débuts et fins d'enregistrement : une relecture qui en croise un est ignorée. */
  const writes = useRef(0);
  /** Titre proposé depuis un cours : seul, il ne suffit pas à créer la note. */
  const prefilledTitle = useRef<string | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [subjectId, setSubjectId] = useState<string | null>(params.subjectId ?? null);
  // Notes communes aux trois espaces ; rangées par catégorie (créée par l'utilisateur).
  const [categoryId, setCategoryId] = useState<string | null>(params.categoryId ?? null);
  const [favorite, setFavorite] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  // L'enregistrement automatique a échoué : le texte affiché n'est pas enregistré.
  const [unsaved, setUnsaved] = useState(false);
  const leave = useUnsavedGuard(unsaved);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ title: '', content: '' });
  /** Note supprimée : plus aucun enregistrement (sinon la sortie de l'écran la recréerait vide). */
  const deleted = useRef(false);
  // Message de l'enregistrement de sortie, lu après le démontage (dernière langue choisie).
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  /** Lien au cours de la note lue : gardé tel quel quand on change sa matière ou sa catégorie. */
  const courseLink = useRef<{ courseSeriesId: string | null; courseDate: string | null }>({
    courseSeriesId: params.courseSeriesId ?? null,
    courseDate: params.courseDate ?? null,
  });
  const applyNote = (n: Note) => {
    courseLink.current = { courseSeriesId: n.courseSeriesId, courseDate: n.courseDate };
    setTitle(n.title);
    setContent(n.content);
    setSubjectId(n.subjectId);
    setCategoryId(n.categoryId);
    setFavorite(n.isFavorite);
    setUpdatedAt(n.updatedAt);
    latest.current = { title: n.title, content: n.content };
    persisted.current = { title: n.title, content: n.content };
  };

  // Nouvelle note prise depuis un cours : titre proposé (§49), dès que la matière est connue.
  useEffect(() => {
    if (!isNew || !params.subjectId || !params.courseDate) return;
    const s = byId.get(params.subjectId);
    if (s && !latest.current.title) {
      const prefilled = t('notes.courseTitle', {
        subject: s.name,
        date: formatShortDate(params.courseDate, labels.lang),
      });
      setTitle(prefilled);
      latest.current.title = prefilled;
      prefilledTitle.current = prefilled;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNew, byId]);

  // Chargement d'une note existante (et nouvel essai après un échec).
  useEffect(() => {
    if (isNew) return;
    let alive = true;
    getNote(db, params.id).then(
      (n) => {
        if (!alive) return;
        if (n) applyNote(n);
        setLoadState(n ? 'ready' : 'missing');
      },
      (e: unknown) => {
        // Écran « Réessayer » plutôt qu'un chargement sans fin ; rien n'est écrit tant que la
        // note n'a pas été lue (sinon la sortie l'enregistrerait vide).
        logger.error(e, { where: 'note.load' });
        if (alive) setLoadState('error');
      },
    );
    return () => {
      alive = false;
    };
  }, [db, params.id, isNew, reloadKey]);

  // La note change ailleurs (synchronisation) pendant qu'elle est ouverte : si rien n'est en cours
  // de frappe, on affiche la nouvelle version ; sinon l'enregistrement gardera les deux.
  useEffect(
    () =>
      subscribeToChanges((tables) => {
        const id = noteIdRef.current;
        if (!id || !tables.has('notes') || deleted.current) return;
        const seen = writes.current;
        getNote(db, id).then(
          (n) => {
            const known = persisted.current;
            if (!n || !known || seen !== writes.current || seen % 2 === 1) return;
            const typing =
              latest.current.title !== known.title || latest.current.content !== known.content;
            if (!typing && (n.title !== known.title || n.content !== known.content)) applyNote(n);
          },
          (e: unknown) => logger.error(e, { where: 'note.refresh' }),
        );
      }),
    [db],
  );

  const fail = (e: unknown) => {
    setStatus('idle');
    showError(
      e instanceof AppError && e.message === 'attachmentTooBig'
        ? 'notes.attachmentTooBig'
        : userMessageKey(e),
    );
  };

  /**
   * Enregistrement (crée la note au premier contenu). Retourne l'id de la note, ou `null` si
   * rien n'est à enregistrer. `explicit` : l'utilisateur agit sur la note (favori…), le titre
   * pré-rempli suffit alors à la créer. `force` : la créer même vide (pièce jointe d'abord).
   */
  const persist = useCallback(
    async (explicit = false, force = false): Promise<string | null> => {
      if (deleted.current) return null;
      if (!noteIdRef.current && !creating.current) {
        const snapshot = { ...latest.current };
        const { title: tt, content: cc } = snapshot;
        const typedTitle = tt.trim() !== '' && (explicit || tt !== prefilledTitle.current);
        if (cc.trim() === '' && !typedTitle && !force) return null;
        setStatus('saving');
        creating.current = createNote(db, {
          title: tt,
          content: cc,
          subjectId,
          courseSeriesId: params.courseSeriesId ?? null,
          courseDate: params.courseDate ?? null,
          categoryId,
        })
          .then((id) => {
            persisted.current = snapshot;
            return id;
          })
          .finally(() => {
            creating.current = null;
          });
        const id = await creating.current;
        setNoteId(id);
        setStatus('saved');
        setUpdatedAt(new Date().toISOString());
        return id;
      }
      // Une création est en cours (frappe rapide) : on l'attend, puis on enregistre la dernière version.
      const id = noteIdRef.current ?? (await creating.current!);
      noteIdRef.current = id;
      // Note pas encore lue (ou lecture en échec) : rien à enregistrer, surtout pas un texte vide.
      const before = persisted.current;
      if (!before) return null;
      const snapshot = { ...latest.current };
      if (snapshot.title === before.title && snapshot.content === before.content) return id;
      setStatus('saving');
      writes.current++;
      try {
        const copied = await saveNoteContent(
          db,
          id,
          snapshot.title,
          snapshot.content,
          before,
          tRef.current('notes.otherVersionSuffix'),
        );
        persisted.current = snapshot;
        if (copied)
          showToast(
            {
              title: tRef.current('notes.otherVersionKept'),
              detail: tRef.current('notes.otherVersionKeptDetail'),
            },
            { tone: 'warning' },
          );
      } finally {
        writes.current++;
      }
      setStatus('saved');
      setUpdatedAt(new Date().toISOString());
      return id;
    },
    [db, subjectId, categoryId, params.courseSeriesId, params.courseDate],
  );

  /** Enregistrement automatique : un échec s'affiche une seule fois, sous le titre, sans alerte. */
  const autosave = useCallback(() => {
    persist().then(
      () => setUnsaved(false),
      (e: unknown) => {
        logger.error(e, { where: 'note.autosave' });
        setStatus('idle');
        setUnsaved(true);
      },
    );
  }, [persist]);

  const scheduleSave = (next: { title?: string; content?: string }) => {
    if (next.title !== undefined) {
      setTitle(next.title);
      latest.current.title = next.title;
    }
    if (next.content !== undefined) {
      // Au-delà de la limite, l'enregistrement serait refusé à chaque frappe : le texte est coupé
      // avant d'être enregistré (collage d'un très long texte).
      const clipped = next.content.slice(0, NOTE_CONTENT_MAX);
      setContent(clipped);
      latest.current.content = clipped;
    }
    if (saveTimer.current) clearTimeout(saveTimer.current);
    // Après un échec, chaque nouvelle modification retente l'enregistrement (sans nouvelle alerte).
    saveTimer.current = setTimeout(autosave, 600);
  };

  const retrySave = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    autosave();
  };

  // Enregistre immédiatement quand on quitte l'écran (dernière version de persist, sans relancer l'effet).
  const persistRef = useRef(persist);
  useEffect(() => {
    persistRef.current = persist;
  }, [persist]);
  useEffect(() => {
    return function saveOnLeave() {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      // L'écran se ferme : un échec ne peut plus s'afficher sous le titre, on le dit par un toast.
      void persistRef.current().catch((e: unknown) => {
        logger.error(e, { where: 'note.saveOnLeave' });
        showToast(
          {
            title: tRef.current('notes.saveFailed'),
            detail: tRef.current('notes.saveFailedDetail'),
          },
          { tone: 'error' },
        );
      });
    };
  }, []);

  const saveMeta = async (next: { subjectId: string | null; categoryId: string | null }) => {
    if (!noteId) return;
    const snapshot = { ...latest.current };
    try {
      await updateNote(db, noteId, {
        title: snapshot.title,
        content: snapshot.content,
        subjectId: next.subjectId,
        ...courseLink.current,
        categoryId: next.categoryId,
      });
      persisted.current = snapshot;
    } catch (e) {
      fail(e);
    }
  };

  const changeSubject = async (value: string | null) => {
    setSubjectId(value);
    await saveMeta({ subjectId: value, categoryId });
  };

  const changeCategory = async (value: string | null) => {
    setCategoryId(value);
    await saveMeta({ subjectId, categoryId: value });
  };

  const toggleFavorite = async () => {
    const id = noteId ?? (await persist(true).catch(fail));
    if (!id) return;
    setFavorite(!favorite);
    setNoteFavorite(db, id, !favorite).catch(fail);
  };

  /** Abandon d'une note créée seulement pour une pièce jointe jamais choisie. */
  const discardIfEmpty = async (id: string) => {
    if (latest.current.title.trim() || latest.current.content.trim()) return;
    await deleteNote(db, id);
    persisted.current = null;
    setNoteId(null);
    setStatus('idle');
  };

  const removeNote = async (id: string) => {
    // Un enregistrement en attente ne doit pas partir après la suppression.
    if (saveTimer.current) clearTimeout(saveTimer.current);
    await deleteNote(db, id);
    // Seulement une fois la suppression réussie : en cas d'échec, le texte reste intact et
    // l'enregistrement de sortie garde la note telle quelle (jamais une note vidée).
    deleted.current = true;
  };

  return {
    isNew,
    noteId,
    /** Id lu tout de suite, même pendant une frappe rapide. */
    hasNote: () => noteIdRef.current !== null,
    loadState,
    retryLoad: () => {
      setLoadState('loading');
      setReloadKey((k) => k + 1);
    },
    title,
    content,
    subjectId,
    categoryId,
    favorite,
    updatedAt,
    status,
    unsaved,
    leave,
    fail,
    persist,
    scheduleSave,
    retrySave,
    changeSubject,
    changeCategory,
    toggleFavorite,
    discardIfEmpty,
    removeNote,
  };
}
