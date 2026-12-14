"use client";

import { Popover } from "@heroui/react";
import { Button } from "../ui/controls";
import { indicatorDetails } from "../../lib/market/indicator-details";
import type { IndicatorName } from "../../lib/market/technical-verdict";

export function InfoTooltip({ label, reference, description }: {
  label: string; reference: string; description: string;
}) {
  return <Popover>
    <Button type="button" aria-label={`Info about ${label}`} className="icon-button size-8 rounded-full text-muted">
      <span aria-hidden="true" className="inline-flex size-4 items-center justify-center rounded-full border border-current font-mono text-[10px] font-semibold">i</span>
    </Button>
    <Popover.Content placement="bottom start" className="terminal-overlay w-80 max-w-[calc(100vw-1rem)]">
      <Popover.Dialog className="p-4 text-xs leading-relaxed">
        <Popover.Heading className="text-sm font-semibold">{label}</Popover.Heading>
        <p className="mt-3 text-muted">Ideal range / decision reference</p>
        <p className="mt-1 whitespace-pre-line">{reference}</p>
        <p className="mt-3">{description}</p>
        <p className="mt-3 text-muted">Reference conditions, not a standalone trade signal or guaranteed outcome.</p>
      </Popover.Dialog>
    </Popover.Content>
  </Popover>;
}

export function IndicatorInfo({ name }: { name: IndicatorName }) {
  return <InfoTooltip {...indicatorDetails(name)} />;
}
