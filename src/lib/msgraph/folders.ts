type GraphFolder = {
  id: string;
  displayName: string;
  childFolderCount?: number;
  totalItemCount?: number;
  unreadItemCount?: number;
};
type GraphError = { error: { code: string; message: string } };
type FolderResult = GraphFolder & { error?: { code: string; message: string } };

export async function listInboxChildFolders(accessToken: string): Promise<GraphFolder[]> {
  const res = await fetch(
    "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/childFolders?$select=id,displayName,childFolderCount,totalItemCount,unreadItemCount&$top=100",
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const data = await res.json() as { value?: GraphFolder[]; error?: unknown };
  return Array.isArray(data.value) ? data.value : [];
}

export async function deleteInboxChildFolderIfEmpty(
  accessToken: string,
  folderId: string
): Promise<{ deleted: boolean; blocked: boolean; error?: { code: string; message: string } }> {
  const folder = await fetch(
    `https://graph.microsoft.com/v1.0/me/mailFolders/${encodeURIComponent(folderId)}?$select=id,totalItemCount,displayName`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const folderData = await folder.json() as { totalItemCount?: number } | GraphError;
  if ('error' in folderData && folderData.error) {
    return { deleted: false, blocked: false, error: folderData.error };
  }

  const totalItemCount = Number((folderData as { totalItemCount?: number }).totalItemCount || 0);
  if (totalItemCount > 0) {
    return { deleted: false, blocked: true };
  }

  const res = await fetch(
    `https://graph.microsoft.com/v1.0/me/mailFolders/${encodeURIComponent(folderId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (res.status === 404) {
    return { deleted: false, blocked: false, error: { code: 'NotFound', message: 'Folder not found.' } };
  }

  if (!res.ok) {
    const err = await res.json() as GraphError;
    return { deleted: false, blocked: false, error: err.error || { code: 'DeleteFolderFailed', message: 'Failed to delete folder.' } };
  }

  return { deleted: true, blocked: false };
}

export async function getOrCreateInboxChildFolder(
  accessToken: string,
  folderName: string
): Promise<{ folder: GraphFolder; alreadyExisted: boolean; error?: { code: string; message: string } }> {
  const existing = await listInboxChildFolders(accessToken);
  const nameLower = folderName.trim().toLowerCase();
  const match = existing.find((f) => f.displayName.trim().toLowerCase() === nameLower);

  if (match) {
    return { folder: match, alreadyExisted: true };
  }

  const res = await fetch(
    "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/childFolders",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ displayName: folderName }),
    }
  );

  const data = await res.json() as FolderResult | GraphError;
  if ("error" in data && data.error) {
    return { folder: { id: "", displayName: folderName }, alreadyExisted: false, error: (data as GraphError).error };
  }
  return { folder: data as GraphFolder, alreadyExisted: false };
}
