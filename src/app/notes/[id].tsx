import Feather from '@expo/vector-icons/Feather';
import { router, Stack, useLocalSearchParams } from 'expo-router';

import { goBack } from '@/components/navigation';
import { AttachmentTile } from '@/components/notes/AttachmentTile';
import { useNoteDraft, type NoteParams } from '@/hooks/useNoteDraft';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, TextInput, View } from 'react-native';

import { NOTE_TITLE_MAX } from '@/shared/fieldLimits';

import { NoteContent } from '@/components/NoteContent';
import { NoteEditor } from '@/components/NoteEditor';
import { subjectOptions } from '@/components/SubjectOptions';
import { useLabels } from '@/hooks/useLabels';
import { useSubjects } from '@/hooks/useSubjects';
import { colorOf } from '@/modules/academic';
import { deleteLocalFile, pickDocument, pickImage, sharePdf } from '@/modules/platform';
import {
  addAttachment,
  listAttachments,
  listNoteCategories,
  noteToHtml,
  removeAttachment,
  toggleCheckbox,
  type Attachment,
} from '@/modules/productivity';
import { toIsoDate } from '@/shared/dates';
import { useDb, useLiveQuery } from '@/shared/db';
import { useSpaces } from '@/shared/SpacesContext';
import { formatDate } from '@/shared/format';
import { minTouchSize, useTheme, variantMaxFontSizeMultiplier } from '@/shared/theme';
import {
  AppText,
  Card,
  Chip,
  ChoiceChips,
  ChoiceSheet,
  confirmDestructive,
  EmptyState,
  KeyboardAvoiding,
  SelectField,
  showError,
  SubjectDot,
  TextButton,
  StateView,
  useInputProps,
  Tappable,
} from '@/shared/ui';

/**
 * Une note : lecture (cases cochables) ou édition (barre d'outils), avec enregistrement automatique.
 * `id = new` crée la note au premier contenu saisi (aucune note vide n'est créée si on ressort ;
 * un titre pré-rempli depuis un cours, laissé tel quel, ne compte pas comme du contenu).
 * Une note n'est réécrite que si son titre ou son texte a vraiment changé : la lire puis la
 * quitter ne change ni sa date ni sa place dans la liste.
 */
export default function NoteScreen() {
  const { t } = useTranslation();
  const labels = useLabels();
  const db = useDb();
  const { colors, radius, spacing, text } = useTheme();
  const inputProps = useInputProps();
  const params = useLocalSearchParams<NoteParams>();
  const { subjects, byId } = useSubjects();

  const note = useNoteDraft(params);
  const { isNew, noteId, title, content, subjectId, categoryId, favorite, updatedAt, fail } = note;
  const [editing, setEditing] = useState(isNew);
  /** Menu « … » de l'en-tête : favori, partager, supprimer. */
  const [menu, setMenu] = useState(false);
  const spaces = useSpaces();
  const categories = useLiveQuery(listNoteCategories, ['note_categories'], []);
  const attachments = useLiveQuery(
    (d) => (noteId ? listAttachments(d, noteId) : Promise.resolve([] as Attachment[])),
    ['attachments'],
    [noteId],
  );

  const onToggleCheck = (line: number) =>
    note.scheduleSave({ content: toggleCheckbox(content, line) });

  const attach = async (kind: 'image' | 'file') => {
    try {
      // Le fichier est rangé dans le dossier de la note : elle est créée avant, par le même chemin
      // que la frappe (sinon le texte tapé ensuite ne serait jamais enregistré).
      const created = !note.hasNote();
      const target = await note.persist(true, true);
      if (!target) return;
      const picked = kind === 'image' ? await pickImage(target) : await pickDocument(target);
      if (picked) await addAttachment(db, target, picked);
      // Choix annulé et rien d'écrit : pas de note vide dans la liste.
      else if (created) await note.discardIfEmpty(target);
    } catch (e) {
      fail(e);
    }
  };

  const removeFile = async (a: Attachment) => {
    const ok = await confirmDestructive(
      t('notes.removeAttachmentTitle', { name: a.name }),
      t('notes.removeAttachmentMessage'),
      t('notes.removeAttachment'),
    );
    if (!ok) return;
    try {
      await removeAttachment(db, a.id);
      deleteLocalFile(a.localPath);
    } catch (e) {
      fail(e);
    }
  };

  const sharePdfFile = async () => {
    const html = noteToHtml(content, {
      title: title.trim() || t('notes.untitled'),
      subtitle: subjectId ? byId.get(subjectId)?.name : undefined,
      footer: t('notes.pdfFooter', { date: formatDate(toIsoDate(new Date()), labels.lang) }),
    });
    try {
      if (!(await sharePdf(html, title, t('notes.sharePdf')))) showError('backup.shareUnavailable');
    } catch (e) {
      fail(e);
    }
  };

  const remove = async () => {
    if (!noteId) {
      note.leave(goBack);
      return;
    }
    const ok = await confirmDestructive(
      t('notes.deleteTitle'),
      t('notes.deleteMessage'),
      t('common.delete'),
    );
    if (!ok) return;
    try {
      const files = attachments.data ?? [];
      await note.removeNote(noteId);
      files.forEach((a) => deleteLocalFile(a.localPath));
      // On garde l'écran tel quel pendant le retour : pas de « Note introuvable » qui clignote.
      note.leave(goBack);
    } catch (e) {
      fail(e);
    }
  };

  if (note.loadState === 'loading' || note.loadState === 'error') {
    return (
      <View style={{ flex: 1, padding: spacing.lg }}>
        <Stack.Screen options={{ title: t('notes.screenTitle') }} />
        <StateView state={note.loadState} onRetry={note.retryLoad} />
      </View>
    );
  }
  if (note.loadState === 'missing' || (!isNew && !noteId)) {
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen options={{ title: t('notes.screenTitle') }} />
        <EmptyState
          icon="alert-circle"
          title={t('notes.notFound')}
          message={t('notes.notFoundHint')}
          action={{ label: t('common.back'), onPress: () => goBack() }}
        />
      </View>
    );
  }

  const subject = subjectId ? byId.get(subjectId) : undefined;
  const category = (categories.data ?? []).find((c) => c.id === categoryId);
  // En-tête : deux commandes au plus. « Modifier / Terminé », puis « … » pour le reste.
  const headerRight = () => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
      <TextButton
        label={editing ? t('notes.done') : t('notes.edit')}
        onPress={() => setEditing(!editing)}
      />
      <Tappable
        accessibilityRole="button"
        accessibilityLabel={t('notes.more')}
        accessibilityState={{ expanded: menu }}
        onPress={() => setMenu(true)}
        style={{
          width: minTouchSize,
          height: minTouchSize,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Feather name="more-horizontal" size={22} color={colors.primary} />
      </Tappable>
    </View>
  );
  const menuSheet = (
    <ChoiceSheet
      visible={menu}
      title={title.trim() || t('notes.screenTitle')}
      onClose={() => setMenu(false)}
      options={[
        {
          label: favorite ? t('notes.unfavorite') : t('notes.favorite'),
          selected: favorite,
          onPress: () => void note.toggleFavorite(),
        },
        ...(noteId
          ? [
              {
                label: t('notes.sharePdf'),
                // La feuille de partage est une autre fenêtre.
                afterDismiss: true,
                onPress: () => void sharePdfFile(),
              },
            ]
          : []),
        {
          label: t('notes.delete'),
          destructive: true,
          afterDismiss: true,
          onPress: () => void remove(),
        },
      ]}
    />
  );

  const files = attachments.data ?? [];
  const attachmentsBlock =
    files.length > 0 ? (
      <View style={{ gap: spacing.sm, padding: spacing.lg, paddingTop: 0 }}>
        <AppText variant="caption" color="muted">
          {t('notes.attachments')}
        </AppText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {files.map((a) => (
            <AttachmentTile
              key={a.id}
              attachment={a}
              onRemove={editing ? () => void removeFile(a) : undefined}
            />
          ))}
        </View>
      </View>
    ) : null;

  const meta = (
    <View style={{ paddingHorizontal: spacing.lg, gap: spacing.sm }}>
      {editing ? (
        <>
          <ChoiceChips
            label={t('noteCategories.field')}
            scroll
            options={[
              { value: null as string | null, label: t('noteCategories.none') },
              ...(categories.data ?? []).map((c) => ({
                value: c.id as string | null,
                label: c.name,
                leading: <SubjectDot color={colorOf({ colorId: c.colorId })} size={10} />,
              })),
              { value: '__new', label: t('noteCategories.new') },
            ]}
            selected={[categoryId]}
            onToggle={(v) =>
              v === '__new' ? router.push('/notes/category-form') : void note.changeCategory(v)
            }
          />
          {spaces.has('study') ? (
            <SelectField
              label={t('notes.subject')}
              value={subjectId}
              noneLabel={t('notes.noSubject')}
              options={subjectOptions(subjects)}
              onChange={(v) => void note.changeSubject(v)}
            />
          ) : null}
        </>
      ) : (
        <View
          style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}
        >
          {subject ? <Chip label={subject.name} subject={colorOf(subject)} /> : null}
          {category ? (
            <Chip label={category.name} subject={colorOf({ colorId: category.colorId })} />
          ) : null}
          {updatedAt ? (
            <AppText variant="caption" color="muted">
              {t('notes.updated', {
                date: formatDate(toIsoDate(new Date(updatedAt)), labels.lang),
              })}
            </AppText>
          ) : null}
        </View>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        {editing ? (
          <TextInput
            accessibilityLabel={t('notes.titlePlaceholder')}
            value={title}
            onChangeText={(v) => note.scheduleSave({ title: v })}
            maxLength={NOTE_TITLE_MAX}
            placeholder={t('notes.titlePlaceholder')}
            {...inputProps}
            maxFontSizeMultiplier={variantMaxFontSizeMultiplier.headline}
            style={{
              flex: 1,
              ...text.headline,
              color: colors.text,
              paddingVertical: spacing.xs,
            }}
          />
        ) : (
          // Lecture : un vrai titre, annoncé comme tel par le lecteur d'écran.
          <AppText
            variant="headline"
            accessibilityRole="header"
            color={title.trim() ? 'text' : 'muted'}
            style={{ flex: 1, paddingVertical: spacing.xs }}
          >
            {title.trim() || t('notes.untitled')}
          </AppText>
        )}
        {note.unsaved && note.status !== 'saving' ? (
          // Échec de l'enregistrement automatique : indiqué une fois, ici, sans alerte bloquante ;
          // la prochaine modification (ou un appui) retente.
          <Tappable
            accessibilityRole="button"
            accessibilityLabel={t('notes.unsavedRetryLabel')}
            accessibilityLiveRegion="polite"
            onPress={note.retrySave}
            style={{
              minHeight: minTouchSize,
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.xs,
            }}
          >
            <Feather name="alert-circle" size={14} color={colors.danger} />
            <AppText variant="caption" color="danger">
              {t('notes.unsavedRetry')}
            </AppText>
          </Tappable>
        ) : note.status !== 'idle' ? (
          <AppText variant="caption" color={note.status === 'saved' ? 'success' : 'muted'}>
            {note.status === 'saved' ? t('notes.saved') : t('notes.saving')}
          </AppText>
        ) : null}
      </View>
    </View>
  );

  return (
    <KeyboardAvoiding>
      <Stack.Screen options={{ title: t('notes.screenTitle'), headerRight }} />
      {menuSheet}
      {editing ? (
        <View style={{ flex: 1 }}>
          <View style={{ paddingTop: spacing.md }}>{meta}</View>
          <NoteEditor
            value={content}
            onChange={(v) => note.scheduleSave({ content: v })}
            placeholder={t('notes.contentPlaceholder')}
            autoFocus={isNew}
            extraActions={[
              { icon: 'image', label: t('notes.addImage'), onPress: () => void attach('image') },
              { icon: 'paperclip', label: t('notes.addFile'), onPress: () => void attach('file') },
            ]}
          />
          {attachmentsBlock}
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={{
            paddingVertical: spacing.md,
            gap: spacing.lg,
            paddingBottom: spacing.xxl * 2,
          }}
        >
          {meta}
          <View style={{ paddingHorizontal: spacing.lg }}>
            <Card style={{ borderRadius: radius.lg }}>
              <NoteContent content={content} onToggleCheck={onToggleCheck} />
            </Card>
          </View>
          {attachmentsBlock}
          <TextButton label={t('notes.delete')} color="danger" onPress={() => void remove()} />
        </ScrollView>
      )}
    </KeyboardAvoiding>
  );
}
