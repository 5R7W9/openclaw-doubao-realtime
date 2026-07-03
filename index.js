import {
  buildDoubaoRealtimeVoiceProvider,
} from './src/provider.js';

export const PLUGIN_ID = 'doubao-realtime';

export default {
  id: PLUGIN_ID,
  name: 'Doubao Realtime',
  description: 'Doubao/Volcengine Realtime Dialogue voice provider for OpenClaw Talk mode.',
  register(api) {
    api.registerRealtimeVoiceProvider(buildDoubaoRealtimeVoiceProvider());
  },
};

export {
  buildDoubaoRealtimeVoiceProvider,
} from './src/provider.js';
