import { FormEvent, useCallback, useEffect, useState } from 'react';
import { User } from '../api/auth';
import { UserPage, usersApi } from '../api/users';
import { useAuth } from '../auth/AuthContext';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Pill } from '../components/ui/Pill';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { TextField } from '../components/ui/TextField';
import { useApiError } from '../hooks/useApiError';
import styles from './AdminUsersPage.module.css';
import { ROLE_LABELS } from './profile/ProfileDetails';

export const PAGE_SIZE = 10;
export const TEAM_NOTE =
  'Admin access is only for the project team (Sonia and Vishaka): the emails in ADMIN_EMAILS, made admins with npm run db:seed-admin. Team accounts cannot be deleted here.';

/**
 * /admin/users (admins only; RequireRole guards the route and the backend checks again).
 * One page of users from GET /users, with search and delete per row. Roles are shown, not edited:
 * admin rights belong to the project team only (ADMIN_EMAILS), so admin rows are locked.
 */
export function AdminUsersPage() {
  const { user: me } = useAuth();
  const toMessage = useApiError();
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState(''); // the search that was submitted
  const [data, setData] = useState<UserPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0); // +1 reloads the page

  const [status, setStatus] = useState('');
  const [actionError, setActionError] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<User | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let current = true; // ignore an answer that arrives after a newer request
    setLoading(true);
    setLoadError('');
    usersApi
      .list({ page, limit: PAGE_SIZE, search })
      .then((result) => current && setData(result))
      .catch((err: unknown) => current && setLoadError(toMessage(err)))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [page, search, attempt, toMessage]);

  function handleSearch(e: FormEvent) {
    e.preventDefault();
    setPage(1);
    setSearch(searchInput.trim());
  }

  function clearSearch() {
    setSearchInput('');
    setSearch('');
    setPage(1);
  }

  async function confirmDelete() {
    if (!deleteTarget || !data) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await usersApi.remove(deleteTarget.id);
      setStatus(`${deleteTarget.name} and their data were deleted.`);
      setActionError('');
      setDeleteTarget(null);
      // The last row of a later page is gone: show the page before it
      if (data.items.length === 1 && page > 1) setPage(page - 1);
      else reload();
    } catch (err) {
      setDeleteError(toMessage(err));
    } finally {
      setDeleting(false);
    }
  }

  const totalPages = Math.max(1, data?.totalPages ?? 1);

  return (
    <div className={styles.page}>
      <h1 className={styles.title}>Users</h1>

      <form role="search" className={styles.search} onSubmit={handleSearch}>
        <TextField
          className={styles.searchField}
          label="Search by name or email"
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          maxLength={100}
        />
        <Button type="submit" disabled={loading}>
          Search
        </Button>
        {search && (
          <Button variant="outline" onClick={clearSearch}>
            Clear
          </Button>
        )}
      </form>

      {status && (
        <p className={styles.status} role="status">
          {status}
        </p>
      )}
      {actionError && (
        <p className={styles.error} role="alert">
          {actionError}
        </p>
      )}

      <Card className={styles.tableCard}>
        {loadError ? (
          <div className={styles.message}>
            <p className={styles.error} role="alert">
              {loadError}
            </p>
            <Button variant="outline" onClick={reload}>
              Try again
            </Button>
          </div>
        ) : !data ? (
          <p className={styles.message} role="status">
            Loading users...
          </p>
        ) : data.items.length === 0 ? (
          <p className={styles.message}>{search ? `No users match "${search}".` : 'No users yet.'}</p>
        ) : (
          <div className={styles.scroll}>
            <table className={styles.table} aria-busy={loading}>
              <caption className="sr-only">
                Users, page {data.page} of {totalPages}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Email</th>
                  <th scope="col">Verified</th>
                  <th scope="col">Role</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((u) => {
                  const isMe = u.id === me?.id;
                  const isAdmin = u.role === 'admin';
                  const locked = isMe || isAdmin || deleting;
                  return (
                    <tr key={u.id} className={isMe ? styles.meRow : undefined}>
                      <td>
                        {u.name}
                        {isMe && <span className={styles.you}> (you)</span>}
                      </td>
                      <td className={styles.email}>{u.email}</td>
                      <td>{u.emailVerified ? 'Yes' : 'No'}</td>
                      <td>
                        {isAdmin ? <Pill variant="active">Admin (project team)</Pill> : <Pill variant="outline">{ROLE_LABELS[u.role]}</Pill>}
                      </td>
                      <td>
                        <Button
                          variant="danger"
                          className={styles.deleteButton}
                          aria-label={`Delete ${u.name}`}
                          aria-describedby={locked ? 'team-note' : undefined}
                          disabled={locked}
                          onClick={() => {
                            setDeleteError('');
                            setDeleteTarget(u);
                          }}
                        >
                          Delete
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p id="team-note" className={styles.note}>
              {TEAM_NOTE}
            </p>
          </div>
        )}
      </Card>

      {data && data.total > 0 && (
        <nav className={styles.pagination} aria-label="Pagination">
          <Button variant="outline" onClick={() => setPage(page - 1)} disabled={loading || page <= 1}>
            Previous
          </Button>
          <span aria-live="polite">
            Page {data.page} of {totalPages} ({data.total} {data.total === 1 ? 'user' : 'users'})
          </span>
          <Button variant="outline" onClick={() => setPage(page + 1)} disabled={loading || page >= totalPages}>
            Next
          </Button>
        </nav>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title={`Delete ${deleteTarget.name}?`}
          description={
            <p>
              This permanently deletes <strong>{deleteTarget.email}</strong> and their chat history. It cannot be undone.
            </p>
          }
          confirmLabel="Delete user"
          busyLabel="Deleting..."
          busy={deleting}
          error={deleteError}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
