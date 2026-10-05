import { MASTER_STATUS_LABELS, type MasterStatus } from '@pfm/shared';

export interface PickerOption {
  id: number;
  name: string;
  status: MasterStatus;
}

/**
 * New records may only use active master data. When editing, the record's
 * current choice stays selectable even if it has since been deactivated or
 * archived (the API allows keeping it).
 */
export function selectableOptions<T extends PickerOption>(options: T[] | undefined, ...keepIds: (number | undefined)[]): T[] {
  return (options ?? []).filter((o) => o.status === 'active' || keepIds.includes(o.id));
}

export const optionLabel = (o: PickerOption) => (o.status === 'active' ? o.name : `${o.name} (${MASTER_STATUS_LABELS[o.status]})`);
