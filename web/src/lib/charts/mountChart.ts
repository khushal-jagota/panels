import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { ChartView } from "./ChartView";
import { ManualMeasurement } from "./components/manual-measurements";
import { drawInTurn, forgetDraw } from "../pageKit/chartMounts";
import type {
  ChartBlock,
  ChartProjection,
  HeadlineStatus,
  MeasureValue,
} from "../pageKit/contracts";
import type { ManualMeasurementAdapter } from "../pageKit/manualMeasurements";
import type {
  ManualWriteCommand,
  RequestSession,
} from "../pageKit/requestSessions";

export type ChartMountInput =
  | { kind: "empty" }
  | {
      kind: "manual";
      key: string;
      block: ChartBlock;
      values: MeasureValue[];
      narrow: boolean;
      compact: boolean;
      integrated: boolean;
      preferenceKey: string;
      session: RequestSession<ManualWriteCommand> | undefined;
      adapter: ManualMeasurementAdapter | undefined;
    }
  | {
      kind: "chart";
      block: ChartBlock;
      projection: ChartProjection | undefined;
      values: MeasureValue[];
      narrow: boolean;
      preferenceKey: string;
      completed: boolean | undefined;
      status: HeadlineStatus | undefined;
      compact: boolean;
      integrated: boolean;
      wide: boolean;
      chatSnapshot: boolean;
      figure: boolean;
      today: string | undefined;
      loading: boolean;
    };

export type ChartMount = {
  render(input: ChartMountInput): void;
  destroy(): void;
};

export function mountChart(host: HTMLElement): ChartMount {
  const root = createRoot(host);
  let drawn = false;
  let destroyed = false;

  const show = (element: ReturnType<typeof createElement> | null) => {
    if (destroyed) return;
    if (element === null) {
      forgetDraw(host);
      drawn = false;
      root.render(null);
      return;
    }
    if (drawn) {
      root.render(element);
      return;
    }
    drawInTurn(host, () => {
      if (destroyed) return;
      drawn = true;
      root.render(element);
    });
  };

  return {
    render(input: ChartMountInput) {
      if (destroyed) return;
      if (input.kind === "empty") {
        show(null);
        return;
      }
      if (input.kind === "manual") {
        show(
          createElement(ManualMeasurement, {
            key: input.key,
            block: input.block,
            values: input.values,
            narrow: input.narrow,
            compact: input.compact,
            integrated: input.integrated,
            preferenceKey: input.preferenceKey,
            session: input.session,
            adapter: input.adapter,
          }),
        );
        return;
      }
      show(
        createElement(ChartView, {
          block: input.block,
          projection: input.projection,
          values: input.values,
          narrow: input.narrow,
          preferenceKey: input.preferenceKey,
          completed: input.completed,
          status: input.status,
          compact: input.compact,
          integrated: input.integrated,
          wide: input.wide,
          chatSnapshot: input.chatSnapshot,
          figure: input.figure,
          today: input.today,
          loading: input.loading,
        }),
      );
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      forgetDraw(host);
      root.unmount();
    },
  };
}
