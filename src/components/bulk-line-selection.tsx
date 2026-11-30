"use client";

import { useState } from "react";

export function useBulkLineSelection() {
  const [ids, setIds] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("");

  function toggle(id: string) {
    setIds(previous => previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id]);
  }

  function clear() {
    setIds([]);
    setMessage("");
  }

  async function apply<T extends { id: string }>(rows: T[], save: (row: T) => Promise<boolean | undefined>) {
    if (running || !rows.length) return;
    setRunning(true);
    setMessage("");
    const completed: string[] = [];
    try {
      for (const row of rows) {
        if (!await save(row)) break;
        completed.push(row.id);
      }
    } finally {
      setIds(previous => previous.filter(id => !completed.includes(id)));
      setMessage(`Saved ${completed.length} of ${rows.length} selected lines.${completed.length < rows.length ? " Remaining lines are still selected." : ""}`);
      setRunning(false);
    }
  }

  return { ids, setIds, running, message, toggle, clear, apply };
}
