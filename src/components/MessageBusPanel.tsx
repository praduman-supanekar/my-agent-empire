import React, { useState } from 'react';
import type { BusMessage, MessageType } from '../types/empire';

interface MessageBusPanelProps {
  messages: BusMessage[];
}

const MESSAGE_TYPES: Array<'ALL' | MessageType> = [
  'ALL',
  'TASK_ASSIGN',
  'PROGRESS',
  'RESULT',
  'BLOCKER',
  'FILE_CONFLICT',
  'STOP',
];

export const MessageBusPanel: React.FC<MessageBusPanelProps> = ({ messages }) => {
  const [filterType, setFilterType] = useState<'ALL' | MessageType>('ALL');

  const filtered =
    filterType === 'ALL'
      ? messages
      : messages.filter((m) => m.type === filterType);

  return (
    <section aria-labelledby="bus-heading" className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <h2 id="bus-heading" className="text-lg font-semibold text-slate-100">
            Agent-to-Agent Message Bus
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Compact worker summaries enforced: TLDR &le; 200 chars · Body &le; 3500 chars · Automatic secret redaction.
          </p>
        </div>

        {/* Interactive Filter Segmented Control */}
        <div
          role="group"
          aria-label="Filter messages by event type"
          className="flex flex-wrap items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg"
        >
          {MESSAGE_TYPES.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setFilterType(t)}
              className={`px-2.5 py-1 text-xs font-mono rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterType === t
                  ? 'bg-blue-600 text-white font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto border border-slate-800 rounded-lg bg-slate-900">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-slate-950/60">
              <th className="py-2.5 px-4">Timestamp & Event</th>
              <th className="py-2.5 px-4">From &rarr; To</th>
              <th className="py-2.5 px-4">Compact Summary (TLDR &amp; Body)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800 text-xs">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={3} className="py-8 px-4 text-center text-slate-400">
                  No bus messages match filter "{filterType}".
                </td>
              </tr>
            ) : (
              filtered.map((msg) => (
                <tr key={msg.id} className="hover:bg-slate-800/40">
                  <td className="py-3 px-4 align-top whitespace-nowrap font-mono tabular-nums">
                    <div
                      className={
                        msg.type === 'FILE_CONFLICT' ||
                        msg.type === 'BLOCKER' ||
                        msg.type === 'STOP'
                          ? 'text-red-400 font-semibold'
                          : msg.type === 'RESULT'
                          ? 'text-emerald-400 font-semibold'
                          : 'text-blue-400 font-semibold'
                      }
                    >
                      {msg.type}
                    </div>
                    <div className="text-slate-400 mt-0.5">
                      {new Date(msg.timestamp).toLocaleTimeString()}
                    </div>
                  </td>
                  <td className="py-3 px-4 align-top whitespace-nowrap font-mono text-slate-300">
                    <div>{msg.fromAgent}</div>
                    <div className="text-slate-400">&rarr; {msg.toAgent}</div>
                    {msg.taskId && (
                      <div className="text-slate-400 mt-0.5">({msg.taskId})</div>
                    )}
                  </td>
                  <td className="py-3 px-4 align-top space-y-1">
                    <div className="font-semibold text-slate-100">
                      {msg.tldr}{' '}
                      <span className="text-slate-400 font-mono font-normal tabular-nums">
                        ({msg.tldr.length}/200 chars)
                      </span>
                    </div>
                    <div className="text-slate-300 font-mono whitespace-pre-wrap leading-relaxed">
                      {msg.body}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};
