type GraphError = { error: { code: string; message: string } };

export type InboxRuleConditionsInput = {
  subjectContains?: string[];
  senderContains?: string[];
  fromAddresses?: string[];
};

type ExistingRule = {
  id: string;
  displayName: string;
  isEnabled: boolean;
  sequence?: number;
  conditions?: {
    subjectContains?: string[];
    senderContains?: string[];
    fromAddresses?: Array<{ address?: string }>;
  };
  actions?: { moveToFolder?: string };
};

export type InboxRuleStatusItem = {
  id: string;
  displayName: string;
  sequence: number;
  isEnabled: boolean;
  conditions: {
    subjectContains?: string[];
    senderContains?: string[];
    fromAddresses?: string[];
  };
  actions: {
    moveToFolder?: string;
  };
};

export async function listInboxRules(accessToken: string): Promise<ExistingRule[]> {
  const res = await fetch(
    "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messageRules",
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const data = await res.json() as { value?: ExistingRule[]; error?: unknown };
  return Array.isArray(data.value) ? data.value : [];
}

export async function listInboxRulesStatus(accessToken: string): Promise<InboxRuleStatusItem[]> {
  const items = await listInboxRules(accessToken);

  const normalize = (values: string[], mode: 'plain' | 'domain' | 'email'): string[] => {
    const normalized = values
      .map((value) => String(value || '').trim())
      .filter(Boolean)
      .map((value) => value.toLowerCase())
      .map((value) => (mode === 'domain' ? value.replace(/^@+/, '') : value));
    return Array.from(new Set(normalized));
  };

  return items.map((item) => ({
    id: String(item.id || ''),
    displayName: String(item.displayName || ''),
    sequence: Number.isFinite(item.sequence) ? Number(item.sequence) : 0,
    isEnabled: !!item.isEnabled,
    conditions: {
      ...(item.conditions?.subjectContains?.length
        ? { subjectContains: normalize(item.conditions.subjectContains, 'plain') }
        : {}),
      ...(item.conditions?.senderContains?.length
        ? { senderContains: normalize(item.conditions.senderContains, 'domain') }
        : {}),
      ...((item.conditions?.fromAddresses ?? []).length
        ? {
          fromAddresses: normalize(
            (item.conditions?.fromAddresses ?? []).map((entry) => String(entry?.address || '')),
            'email'
          ),
        }
        : {}),
    },
    actions: {
      moveToFolder: item.actions?.moveToFolder,
    },
  }));
}

export async function disableInboxRule(
  accessToken: string,
  ruleId: string
): Promise<{ changed: boolean; notFound: boolean; error?: { code: string; message: string } }> {
  const existing = await listInboxRules(accessToken);
  const match = existing.find((r) => String(r.id || '') === String(ruleId || ''));
  if (!match) {
    return { changed: false, notFound: true };
  }
  if (!match.isEnabled) {
    return { changed: false, notFound: false };
  }

  const res = await fetch(
    `https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messageRules/${encodeURIComponent(ruleId)}`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ isEnabled: false }),
    }
  );

  if (res.status === 404) {
    return { changed: false, notFound: true };
  }

  if (!res.ok) {
    const data = await res.json() as GraphError;
    return { changed: false, notFound: false, error: data.error || { code: 'DisableRuleFailed', message: 'Failed to disable rule.' } };
  }

  return { changed: true, notFound: false };
}

export async function deleteInboxRule(
  accessToken: string,
  ruleId: string
): Promise<{ deleted: boolean; notFound: boolean; error?: { code: string; message: string } }> {
  const res = await fetch(
    `https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messageRules/${encodeURIComponent(ruleId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (res.status === 404) {
    return { deleted: false, notFound: true };
  }

  if (!res.ok) {
    const data = await res.json() as GraphError;
    return { deleted: false, notFound: false, error: data.error || { code: 'DeleteRuleFailed', message: 'Failed to delete rule.' } };
  }

  return { deleted: true, notFound: false };
}

export async function getOrCreateInboxRule(
  accessToken: string,
  folderId: string,
  conditions: InboxRuleConditionsInput
): Promise<{ rule: { id?: string; displayName?: string }; alreadyExisted: boolean; error?: { code: string; message: string } }> {
  const existing = await listInboxRules(accessToken);

  const normalizeSet = (values: string[], mode: 'plain' | 'domain' | 'email'): string[] => {
    const normalized = values
      .map((v) => String(v || '').trim())
      .filter(Boolean)
      .map((v) => v.toLowerCase())
      .map((v) => {
        if (mode === 'domain') return v.replace(/^@+/, '');
        return v;
      });
    return Array.from(new Set(normalized)).sort();
  };

  const requested = {
    subjectContains: normalizeSet(conditions.subjectContains ?? [], 'plain'),
    senderContains: normalizeSet(conditions.senderContains ?? [], 'domain'),
    fromAddresses: normalizeSet(conditions.fromAddresses ?? [], 'email'),
  };

  if (!requested.subjectContains.length && !requested.senderContains.length && !requested.fromAddresses.length) {
    return {
      rule: {},
      alreadyExisted: false,
      error: { code: 'InvalidRuleConditions', message: 'At least one non-empty condition array is required.' },
    };
  }

  const sameSet = (a: string[], b: string[]): boolean => {
    if (a.length !== b.length) return false;
    return a.every((value, idx) => value === b[idx]);
  };

  const match = existing.find((r) => {
    if (!r.isEnabled) return false;
    if (r.actions?.moveToFolder !== folderId) return false;

    const normalizedExisting = {
      subjectContains: normalizeSet(r.conditions?.subjectContains ?? [], 'plain'),
      senderContains: normalizeSet(r.conditions?.senderContains ?? [], 'domain'),
      fromAddresses: normalizeSet((r.conditions?.fromAddresses ?? []).map((entry) => String(entry?.address || '')), 'email'),
    };

    return (
      sameSet(requested.subjectContains, normalizedExisting.subjectContains) &&
      sameSet(requested.senderContains, normalizedExisting.senderContains) &&
      sameSet(requested.fromAddresses, normalizedExisting.fromAddresses)
    );
  });

  if (match) {
    return { rule: { id: match.id, displayName: match.displayName }, alreadyExisted: true };
  }

  const numericSequences = existing
    .map((r) => r.sequence)
    .filter((value): value is number => Number.isFinite(value));
  const nextSequence = numericSequences.length ? Math.max(...numericSequences) + 1 : 1;

  const graphConditions: {
    subjectContains?: string[];
    senderContains?: string[];
    fromAddresses?: Array<{ address: string }>;
  } = {};
  if (requested.subjectContains.length) graphConditions.subjectContains = requested.subjectContains;
  if (requested.senderContains.length) graphConditions.senderContains = requested.senderContains;
  if (requested.fromAddresses.length) {
    graphConditions.fromAddresses = requested.fromAddresses.map((address) => ({ address }));
  }

  const displayLabel =
    requested.subjectContains[0] ||
    requested.fromAddresses[0] ||
    requested.senderContains[0] ||
    'inbox';

  const res = await fetch(
    "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messageRules",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        displayName: `Move ${displayLabel} emails`,
        sequence: nextSequence,
        isEnabled: true,
        conditions: graphConditions,
        actions: { moveToFolder: folderId },
      }),
    }
  );

  const data = await res.json() as { id?: string; displayName?: string } | GraphError;
  if ("error" in data && data.error) {
    return { rule: {}, alreadyExisted: false, error: (data as GraphError).error };
  }
  return { rule: data as { id?: string; displayName?: string }, alreadyExisted: false };
}
