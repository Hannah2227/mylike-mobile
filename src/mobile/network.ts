import { NetworkStateType, useNetworkState } from 'expo-network';

// 网络类型只用来决定“没有开移动预热时要不要省流量”：开关关掉时只有 Wi-Fi 预热。
export function useWifiConnected(): boolean {
  const state = useNetworkState();
  return state.type === NetworkStateType.WIFI && state.isConnected !== false && state.isInternetReachable !== false;
}