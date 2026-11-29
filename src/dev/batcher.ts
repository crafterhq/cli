import { ChangeKind, FileChange } from './hot-reload';

/**
 * Collects watcher events and flushes them in one go `delayMs` (100 ms) after the last event.
 * Changes arriving during a flush wait for the next one (flushes are serial). The last event for a file wins.
 */
export class ChangeBatcher {
    private pending = new Map<string, ChangeKind>();
    private timer: NodeJS.Timeout | null = null;
    private running: Promise<void> | null = null;

    constructor(private readonly flushFn: (changes: FileChange[]) => Promise<void>, private readonly delayMs = 100) {}

    add(path: string, kind: ChangeKind): void {
        this.pending.set(path, kind);
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.flush();
        }, this.delayMs);
    }

    get size(): number {
        return this.pending.size;
    }

    async flush(): Promise<void> {
        if (this.running) {
            await this.running;
            if (this.running) return this.running;
        }
        if (this.pending.size === 0) return;
        const changes = [...this.pending].map(([path, kind]) => ({ path, kind }));
        this.pending = new Map();
        this.running = this.flushFn(changes)
            .catch(() => undefined)
            .finally(() => {
                this.running = null;
            });
        await this.running;
        if (this.pending.size > 0 && !this.timer) await this.flush();
    }

    async close(): Promise<void> {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        await this.flush();
    }
}
