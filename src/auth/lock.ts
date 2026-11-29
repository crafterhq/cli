import * as fs from 'fs';
import * as path from 'path';

/**
 * Simple cross-process file lock (a lock file created with O_EXCL).
 * Token refreshes are serialized with this lock: sending the same refresh token twice makes the server revoke the whole session.
 *
 * Stale lock: if the owning process is gone or the lock is older than `staleMs`, it is removed and retried.
 */

export interface LockOptions {
    /** Maximum time to wait for the lock */
    timeoutMs?: number;
    /** Locks older than this are stale (must exceed the refresh request timeout) */
    staleMs?: number;
    retryMs?: number;
}

function pidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    if (pid === process.pid) return true;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e: any) {
        return e?.code === 'EPERM';
    }
}

function isStale(lockPath: string, staleMs: number): boolean {
    try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) return true;
        const pid = Number(fs.readFileSync(lockPath, 'utf8').split(':')[0]);
        return !pidAlive(pid);
    } catch {
        // The lock was removed meanwhile or could not be read: retry
        return false;
    }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Acquires the lock; returns a release function */
export async function acquireLock(lockPath: string, options: LockOptions = {}): Promise<() => void> {
    const timeoutMs = options.timeoutMs ?? 30_000;
    const staleMs = options.staleMs ?? 60_000;
    const retryMs = options.retryMs ?? 50;
    const deadline = Date.now() + timeoutMs;
    fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;

    for (;;) {
        try {
            const fd = fs.openSync(lockPath, 'wx', 0o600);
            fs.writeSync(fd, token);
            fs.closeSync(fd);
            let released = false;
            return () => {
                if (released) return;
                released = true;
                try {
                    // Only remove our own lock (someone else may have taken it after it went stale)
                    if (fs.readFileSync(lockPath, 'utf8') === token) fs.unlinkSync(lockPath);
                } catch {
                    // already gone
                }
            };
        } catch (e: any) {
            if (e?.code !== 'EEXIST') throw e;
        }
        if (isStale(lockPath, staleMs)) {
            try {
                fs.unlinkSync(lockPath);
            } catch {
                // removed by another process
            }
            continue;
        }
        if (Date.now() > deadline) {
            throw new Error(`Lock timeout: ${lockPath}`);
        }
        await sleep(retryMs + Math.floor(Math.random() * retryMs));
    }
}

export async function withLock<T>(lockPath: string, fn: () => Promise<T>, options?: LockOptions): Promise<T> {
    const release = await acquireLock(lockPath, options);
    try {
        return await fn();
    } finally {
        release();
    }
}
