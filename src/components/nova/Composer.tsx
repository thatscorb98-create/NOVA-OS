import React from 'react';
import { ActivityIndicator, Pressable, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';

import { AppText } from '@/components/ui/AppText';
import { colors, fonts, radius, spacing } from '@/theme';

interface ComposerProps {
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  placeholder?: string;
  /** Opens the device file picker. Omit to hide the paperclip. */
  onAttach?: () => void;
  attaching?: boolean;
  attachments?: { name: string }[];
  onRemoveAttachment?: (name: string) => void;
}

const MAX_LENGTH = 2000;

export function Composer({
  value,
  onChangeText,
  onSend,
  placeholder = 'Command NOVA…',
  onAttach,
  attaching,
  attachments = [],
  onRemoveAttachment,
}: ComposerProps) {
  const canSend = value.trim().length > 0;

  return (
    <View
      style={{
        borderTopWidth: 1,
        borderTopColor: colors.hairline,
        backgroundColor: 'rgba(5, 6, 12, 0.96)',
      }}
    >
      {attachments.length > 0 ? (
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: 6,
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.sm,
          }}
        >
          {attachments.map((attachment) => (
            <Pressable
              key={attachment.name}
              onPress={() => onRemoveAttachment?.(attachment.name)}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${attachment.name}`}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingHorizontal: spacing.sm + 2,
                paddingVertical: 5,
                borderRadius: radius.pill,
                borderWidth: 1,
                borderColor: colors.panelBorder,
                backgroundColor: 'rgba(139, 92, 246, 0.12)',
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Ionicons name="document-text-outline" size={11} color={colors.violetBright} />
              <AppText variant="micro" style={{ letterSpacing: 0, color: colors.text }}>
                {attachment.name}
              </AppText>
              <Ionicons name="close" size={11} color={colors.textDim} />
            </Pressable>
          ))}
        </View>
      ) : null}

      <View
        style={{
          flexDirection: 'row',
          alignItems: 'flex-end',
          gap: spacing.sm,
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.sm,
          paddingBottom: spacing.md,
        }}
      >
        <View
          style={{
            flex: 1,
            flexDirection: 'row',
            alignItems: 'flex-end',
            paddingHorizontal: spacing.md,
            paddingVertical: spacing.sm,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: colors.panelBorder,
            backgroundColor: 'rgba(10, 14, 28, 0.9)',
          }}
        >
          {onAttach ? (
            <Pressable
              onPress={onAttach}
              disabled={attaching}
              accessibilityRole="button"
              accessibilityLabel="Attach a text file"
              style={{ paddingRight: spacing.sm, paddingBottom: 5 }}
            >
              {attaching ? (
                <ActivityIndicator size="small" color={colors.textDim} />
              ) : (
                <Ionicons name="attach" size={20} color={colors.textMuted} />
              )}
            </Pressable>
          ) : null}

          <TextInput
            value={value}
            onChangeText={onChangeText}
            placeholder={placeholder}
            placeholderTextColor={colors.textDim}
            multiline
            maxLength={MAX_LENGTH}
            style={{
              flex: 1,
              color: colors.text,
              fontFamily: fonts.body,
              fontSize: 14.5,
              lineHeight: 20,
              maxHeight: 120,
              paddingTop: 6,
              paddingBottom: 6,
            }}
            onSubmitEditing={onSend}
            returnKeyType="send"
            blurOnSubmit={false}
            accessibilityLabel="Message NOVA"
          />
        </View>

        <Pressable
          onPress={onSend}
          disabled={!canSend}
          accessibilityRole="button"
          accessibilityLabel="Send message"
          style={({ pressed }) => ({
            width: 44,
            height: 44,
            borderRadius: radius.pill,
            overflow: 'hidden',
            opacity: canSend ? (pressed ? 0.8 : 1) : 0.35,
          })}
        >
          <LinearGradient
            colors={[colors.violet, colors.violetDeep]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}
          >
            <Ionicons name="arrow-up" size={19} color={colors.white} />
          </LinearGradient>
        </Pressable>
      </View>
    </View>
  );
}
