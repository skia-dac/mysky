import Feather from '@expo/vector-icons/Feather';
import { Image } from 'expo-image';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { attachmentExists, attachmentUri, formatSize, openLocalFile } from '@/modules/platform';
import type { Attachment } from '@/modules/productivity';
import { logger } from '@/shared/logger';
import { minTouchSize, useTheme } from '@/shared/theme';
import { AppText, showError, showToast, Tappable } from '@/shared/ui';

/** Pièce jointe d'une note : vignette, nom, taille ; un appui l'ouvre. */
export function AttachmentTile({
  attachment: a,
  onRemove,
}: {
  attachment: Attachment;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  const { colors, radius, spacing } = useTheme();
  const exists = attachmentExists(a.localPath);
  const cannotOpen = () =>
    showToast(
      {
        title: t('notes.attachmentCannotOpen'),
        detail: t('notes.attachmentCannotOpenDetail'),
      },
      { tone: 'error' },
    );
  const open = () => {
    if (!exists) {
      showError('notes.attachmentMissing');
      return;
    }
    openLocalFile(attachmentUri(a.localPath), a.mimeType, a.name)
      .then((ok) => {
        if (!ok) cannotOpen();
      })
      .catch((e: unknown) => {
        logger.error(e, { where: 'note.openAttachment' });
        cannotOpen();
      });
  };
  return (
    <View style={{ width: 132, gap: spacing.xs }}>
      <Tappable
        accessibilityRole="button"
        accessibilityLabel={a.name}
        onPress={open}
        style={{
          height: 96,
          borderRadius: radius.md,
          overflow: 'hidden',
          backgroundColor: colors.primarySoft,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {a.kind === 'image' && exists ? (
          <Image
            source={{ uri: attachmentUri(a.localPath) }}
            style={{ width: '100%', height: '100%' }}
            contentFit="cover"
            accessibilityLabel={a.name}
          />
        ) : (
          <Feather name={exists ? 'file' : 'alert-circle'} size={30} color={colors.primary} />
        )}
      </Tappable>
      <AppText variant="caption" numberOfLines={1}>
        {a.name}
      </AppText>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <AppText variant="caption" color="muted">
          {formatSize(a.size)}
        </AppText>
        {onRemove ? (
          <Tappable
            accessibilityRole="button"
            accessibilityLabel={`${t('notes.removeAttachment')} ${a.name}`}
            onPress={onRemove}
            // Zone tactile d'au moins 44 pt, même si le texte est petit.
            style={{
              minHeight: minTouchSize,
              minWidth: minTouchSize,
              alignItems: 'flex-end',
              justifyContent: 'center',
            }}
          >
            <AppText variant="caption" color="danger">
              {t('notes.removeAttachment')}
            </AppText>
          </Tappable>
        ) : null}
      </View>
    </View>
  );
}
