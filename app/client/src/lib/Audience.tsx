import { Input } from '@databricks/appkit-ui/react';
import { groupList } from './api';
import { useMe } from './useMe';

export function Audience({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const { me } = useMe();
  const groups = groupList(value);
  if (!me) return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {[
          { label: 'Solo desarrolladores', text: '' },
          { label: 'Todos los consumidores', text: me.consumerGroup },
        ].map(({ label, text }) => (
          <button
            type="button"
            key={label}
            aria-pressed={value === text}
            onClick={() => onChange(text)}
            className="border rounded-md px-2 py-1 text-xs aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          >
            {label}
          </button>
        ))}
      </div>
      <Input
        aria-label="Grupos con acceso"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="O escribe grupos separados por comas"
      />
      <p className="text-xs text-muted-foreground">
        {groups.length === 0
          ? 'Solo los desarrolladores verán este artefacto.'
          : groups.includes(me.consumerGroup)
            ? 'Todos los consumidores podrán abrirlo.'
            : 'Un consumidor debe pertenecer a uno de estos grupos para abrirlo.'}{' '}
        Compartir no otorga acceso a las tablas ni quita máscaras.
      </p>
    </div>
  );
}
