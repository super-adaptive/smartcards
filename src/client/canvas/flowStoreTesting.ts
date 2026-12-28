import { type ReactFlowStoreApi, useReactFlowStoreApi } from '@xyflow/react';
import { useMemo } from 'react';

/** The React Flow state the tests set, each field on the store React Flow 13 keeps it in. */
export interface FlowTestState {
  transform?: [number, number, number];
  width?: number;
  height?: number;
  domNode?: HTMLDivElement | null;
  nodes?: never;
}

/** Sets test state on React Flow 13's split stores the way React Flow 12's one store took it. */
export function setFlowTestState(api: ReactFlowStoreApi, st: FlowTestState): void {
  const { transform, width, height, domNode, nodes } = st;
  const viewport = {
    ...(transform && { transform }),
    ...(width !== undefined && { width }),
    ...(height !== undefined && { height }),
  };
  // The viewport last: what listens to it (a pane resize measures the pane) finds the rest already set, as it did when
  // React Flow 12 set everything at once.
  if (domNode !== undefined) api.optionsStore.setState({ domNode });
  if (nodes !== undefined) api.nodesStore.setState({ nodes });
  if (Object.keys(viewport).length > 0) api.viewportStore.setState(viewport);
}

/** The provider's stores, with `setState` taking `FlowTestState`. */
export function useFlowTestStore(): { setState: (st: FlowTestState) => void } {
  const api = useReactFlowStoreApi();
  return useMemo(() => ({ setState: (st: FlowTestState) => setFlowTestState(api, st) }), [api]);
}
