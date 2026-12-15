import { t } from '@/i18n';
import type { ChannelView } from '@/types';
import { GlassSelect } from './liquid-glass';

export function ChannelPicker({
  channels,
  label,
  value,
  onChange,
}: {
  channels: ChannelView[];
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <GlassSelect
      label={label}
      hideLabel
      tempo="quick"
      className="channel-picker"
      options={[{ value: '', label: t('全部通道') }, ...channels.map((c) => ({ value: c.channel_id, label: c.name }))]}
      value={value}
      onValueChange={(v) => onChange(v ?? '')}
    />
  );
}
