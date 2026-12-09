export type ThemeId = 'sky' | 'white' | 'blue' | 'aurora' | 'emerald';

export interface GlassTheme {
  id: ThemeId;
  name: string;
  bgGradient: string;
  cardBg: string;
  isLight: boolean;
  accentColor: string;
  accentGradient: string;
  textPrimary: string;
  textSecondary: string;
}

export const GLASS_THEMES: Record<ThemeId, GlassTheme> = {
  sky: {
    id: 'sky',
    name: 'Xanh da trời',
    bgGradient: 'linear-gradient(145deg, #0c4a6e 0%, #0284c7 48%, #7dd3fc 100%)',
    cardBg: 'linear-gradient(135deg, rgba(255,255,255,0.28), rgba(255,255,255,0.10))',
    isLight: false,
    accentColor: '#38bdf8',
    accentGradient: 'linear-gradient(135deg, #38bdf8, #0284c7)',
    textPrimary: '#ffffff',
    textSecondary: '#e0f2fe',
  },
  white: {
    id: 'white',
    name: 'Trắng',
    bgGradient: 'linear-gradient(145deg, #dbeafe 0%, #f8fafc 52%, #e0f2fe 100%)',
    cardBg: 'linear-gradient(135deg, rgba(255,255,255,0.88), rgba(255,255,255,0.58))',
    isLight: true,
    accentColor: '#0284c7',
    accentGradient: 'linear-gradient(135deg, #0ea5e9, #2563eb)',
    textPrimary: '#0f172a',
    textSecondary: '#475569',
  },
  blue: {
    id: 'blue',
    name: 'Xanh dương',
    bgGradient: 'linear-gradient(145deg, #0f172a 0%, #1d4ed8 55%, #3b82f6 100%)',
    cardBg: 'linear-gradient(135deg, rgba(255,255,255,0.24), rgba(255,255,255,0.09))',
    isLight: false,
    accentColor: '#60a5fa',
    accentGradient: 'linear-gradient(135deg, #60a5fa, #2563eb)',
    textPrimary: '#ffffff',
    textSecondary: '#dbeafe',
  },
  aurora: {
    id: 'aurora',
    name: 'Tím Cực Quang',
    bgGradient: 'linear-gradient(145deg, #1e1b4b 0%, #4338ca 52%, #0ea5e9 100%)',
    cardBg: 'linear-gradient(135deg, rgba(255,255,255,0.25), rgba(255,255,255,0.10))',
    isLight: false,
    accentColor: '#a78bfa',
    accentGradient: 'linear-gradient(135deg, #a78bfa, #6366f1)',
    textPrimary: '#ffffff',
    textSecondary: '#e0e7ff',
  },
  emerald: {
    id: 'emerald',
    name: 'Ngọc Lục Bảo',
    bgGradient: 'linear-gradient(145deg, #064e3b 0%, #0d9488 54%, #6ee7b7 100%)',
    cardBg: 'linear-gradient(135deg, rgba(255,255,255,0.26), rgba(255,255,255,0.10))',
    isLight: false,
    accentColor: '#34d399',
    accentGradient: 'linear-gradient(135deg, #34d399, #059669)',
    textPrimary: '#ffffff',
    textSecondary: '#d1fae5',
  },
};

export interface InstalledAppMock {
  id: string;
  name: string;
  pkg: string;
  color: string;
  shortIcon: string;
  selected: boolean;
  category?: 'installed' | 'system';
}

export const INITIAL_APPS: InstalledAppMock[] = [
  { id: 'zalo', name: 'Zalo', pkg: 'com.zing.zalo', color: 'linear-gradient(135deg, #38bdf8, #0284c7)', shortIcon: 'Z', selected: true, category: 'installed' },
  { id: 'sms', name: 'Tin nhắn SMS', pkg: 'com.android.mms', color: 'linear-gradient(135deg, #34d399, #059669)', shortIcon: 'SMS', selected: true, category: 'system' },
  { id: 'momo', name: 'Ví MoMo', pkg: 'com.mservice.momotransfer', color: 'linear-gradient(135deg, #f472b6, #be185d)', shortIcon: 'M', selected: true, category: 'installed' },
  { id: 'vcb', name: 'VCB Digibank (Thông báo)', pkg: 'com.VCB', color: 'linear-gradient(135deg, #4ade80, #15803d)', shortIcon: 'VCB', selected: true, category: 'installed' },
  { id: 'messenger', name: 'Messenger', pkg: 'com.facebook.orca', color: 'linear-gradient(135deg, #818cf8, #4f46e5)', shortIcon: 'Msg', selected: false, category: 'installed' },
  { id: 'facebook', name: 'Facebook', pkg: 'com.facebook.katana', color: 'linear-gradient(135deg, #60a5fa, #1d4ed8)', shortIcon: 'FB', selected: false, category: 'installed' },
  { id: 'tiktok', name: 'TikTok', pkg: 'com.ss.android.ugc.trill', color: 'linear-gradient(135deg, #334155, #0f172a)', shortIcon: 'TT', selected: false, category: 'installed' },
  { id: 'youtube', name: 'YouTube', pkg: 'com.google.android.youtube', color: 'linear-gradient(135deg, #f87171, #dc2626)', shortIcon: 'YT', selected: false, category: 'installed' },
  { id: 'viettel_money', name: 'Viettel Money', pkg: 'com.bplus.vtpay', color: 'linear-gradient(135deg, #fb7185, #e11d48)', shortIcon: 'VM', selected: false, category: 'installed' },
  { id: 'gmail', name: 'Gmail', pkg: 'com.google.android.gm', color: 'linear-gradient(135deg, #fb923c, #dc2626)', shortIcon: 'GM', selected: false, category: 'installed' },
  { id: 'shopee', name: 'Shopee', pkg: 'com.shopee.vn', color: 'linear-gradient(135deg, #fb923c, #ea580c)', shortIcon: 'S', selected: false, category: 'installed' },
  { id: 'lazada', name: 'Lazada', pkg: 'com.lazada.android', color: 'linear-gradient(135deg, #818cf8, #db2777)', shortIcon: 'LZ', selected: false, category: 'installed' },
  { id: 'grab', name: 'Grab', pkg: 'com.grabtaxi.passenger', color: 'linear-gradient(135deg, #22c55e, #15803d)', shortIcon: 'G', selected: false, category: 'installed' },
  { id: 'be', name: 'Be - Đặt xe & Giao hàng', pkg: 'xyz.be.customer', color: 'linear-gradient(135deg, #facc15, #ca8a04)', shortIcon: 'be', selected: false, category: 'installed' },
  { id: 'xanhsm', name: 'Xanh SM', pkg: 'com.gsm.customer', color: 'linear-gradient(135deg, #2dd4bf, #0f766e)', shortIcon: 'XSM', selected: false, category: 'installed' },
  { id: 'techcombank', name: 'Techcombank Mobile', pkg: 'vn.com.techcombank.bb.app', color: 'linear-gradient(135deg, #ef4444, #991b1b)', shortIcon: 'TCB', selected: false, category: 'installed' },
  { id: 'mbbank', name: 'MB Bank', pkg: 'com.mbmobile', color: 'linear-gradient(135deg, #3b82f6, #1e3a8a)', shortIcon: 'MB', selected: false, category: 'installed' },
  { id: 'acb', name: 'ACB ONE', pkg: 'mobile.acb.com.vn', color: 'linear-gradient(135deg, #0ea5e9, #1d4ed8)', shortIcon: 'ACB', selected: false, category: 'installed' },
  { id: 'bidv', name: 'BIDV SmartBanking', pkg: 'com.vnpay.bidv', color: 'linear-gradient(135deg, #14b8a6, #047857)', shortIcon: 'BIDV', selected: false, category: 'installed' },
  { id: 'vpbank', name: 'VPBank NEO', pkg: 'com.vnpay.vpbankonline', color: 'linear-gradient(135deg, #10b981, #065f46)', shortIcon: 'VPB', selected: false, category: 'installed' },
  { id: 'tpbank', name: 'TPBank Mobile', pkg: 'com.tpb.mb.gprsandroid', color: 'linear-gradient(135deg, #a855f7, #6b21a8)', shortIcon: 'TPB', selected: false, category: 'installed' },
  { id: 'zalopay', name: 'ZaloPay', pkg: 'vn.com.vng.zalopay', color: 'linear-gradient(135deg, #38bdf8, #0369a1)', shortIcon: 'ZP', selected: false, category: 'installed' },
  { id: 'settings', name: 'Cài đặt', pkg: 'com.android.settings', color: 'linear-gradient(135deg, #64748b, #334155)', shortIcon: 'CĐ', selected: false, category: 'system' },
  { id: 'google_maps', name: 'Google Maps', pkg: 'com.google.android.apps.maps', color: 'linear-gradient(135deg, #4ade80, #0284c7)', shortIcon: 'Map', selected: false, category: 'installed' },
  { id: 'chrome', name: 'Google Chrome', pkg: 'com.android.chrome', color: 'linear-gradient(135deg, #fbbf24, #2563eb)', shortIcon: 'Chr', selected: false, category: 'installed' },
  { id: 'telegram', name: 'Telegram', pkg: 'org.telegram.messenger', color: 'linear-gradient(135deg, #38bdf8, #0284c7)', shortIcon: 'TG', selected: false, category: 'installed' },
  { id: 'whatsapp', name: 'WhatsApp', pkg: 'com.whatsapp', color: 'linear-gradient(135deg, #4ade80, #16a34a)', shortIcon: 'WA', selected: false, category: 'installed' },
  { id: 'instagram', name: 'Instagram', pkg: 'com.instagram.android', color: 'linear-gradient(135deg, #f472b6, #f59e0b)', shortIcon: 'IG', selected: false, category: 'installed' },
  { id: 'vneid', name: 'VNeID', pkg: 'com.vnid', color: 'linear-gradient(135deg, #ef4444, #b91c1c)', shortIcon: 'VNe', selected: false, category: 'system' },
  { id: 'phone_dialer', name: 'Cuộc gọi hệ thống', pkg: 'com.android.dialer', color: 'linear-gradient(135deg, #34d399, #0d9488)', shortIcon: 'Gọi', selected: false, category: 'system' },
];

export interface HistoryEntry {
  id: string;
  category: 'notification' | 'command' | 'chat';
  title: string;
  content: string;
  source: string;
  time: string;
}

export const INITIAL_HISTORY: HistoryEntry[] = [
  {
    id: 'h1',
    category: 'notification',
    title: 'VCB Digibank • Biến động số dư',
    content: 'Anh vừa nhận chuyển khoản năm triệu đồng từ số điện thoại không bảy chín, năm sáu bảy, tám chín hai ba.',
    source: 'Notification Shade',
    time: '14:22',
  },
  {
    id: 'h2',
    category: 'command',
    title: 'Lệnh giọng nói',
    content: 'Mở bài hát Anh Nhớ Em -> Đã mở Tab 4 Web và phát nhạc YouTube.',
    source: 'Trợ Lý 3D',
    time: '13:50',
  },
  {
    id: 'h3',
    category: 'chat',
    title: 'Cảnh báo thời tiết Bình Tân',
    content: 'Lương ơi sau 1 giờ sẽ có mưa to ở Bình Tân, anh nhớ về nhà sớm nhé, nếu ra đường nhớ mang theo áo mưa.',
    source: 'Thời tiết Bình Tân',
    time: '13:15',
  },
];

export interface VoicePackItem {
  id: string;
  name: string;
  style: string;
  sizeMb: number;
  rate: number;
  pitch: number;
  downloaded: boolean;
  sampleText: string;
}

export const INITIAL_VOICES: VoicePackItem[] = [
  {
    id: 'chau_tinh_tri',
    name: 'Châu Tinh Trì hài hước',
    style: 'Hài hước, nhấn nhá bá đạo',
    sizeMb: 28,
    rate: 1.1,
    pitch: 1.18,
    downloaded: true,
    sampleText: 'Ái chà! Anh vừa nhận chuyển khoản năm triệu rồi nha đại ca, đi uống trà sữa thôi!',
  },
  {
    id: 'vui_nhon',
    name: 'Vui nhộn năng động',
    style: 'Nhanh nhẹn, tươi tắn',
    sizeMb: 26,
    rate: 1.14,
    pitch: 1.24,
    downloaded: false,
    sampleText: 'Dạ em nghe, anh Lương cần gì ạ? Hôm nay thời tiết Bình Tân sắp có mưa nhé anh.',
  },
  {
    id: 'nu_mien_nam',
    name: 'Nữ miền Nam dịu dàng',
    style: 'Ngọt ngào, truyền cảm',
    sizeMb: 63,
    rate: 0.98,
    pitch: 1.08,
    downloaded: true,
    sampleText: 'Dạ anh Lương, em nghe nè',
  },
  {
    id: 'nu_mien_bac',
    name: 'Nữ miền Bắc chuẩn',
    style: 'Rõ từng chữ, trang trọng',
    sizeMb: 58,
    rate: 1.0,
    pitch: 1.03,
    downloaded: false,
    sampleText: 'Xin chào anh Lương, hệ thống đọc thông báo tiếng Việt đã sẵn sàng phục vụ.',
  },
  {
    id: 'nu_ai',
    name: 'Nữ Trợ Lý Thông Minh',
    style: 'Tự nhiên, đọc số tiền chuẩn',
    sizeMb: 34,
    rate: 1.04,
    pitch: 1.12,
    downloaded: false,
    sampleText: 'Số điện thoại không bảy chín, năm sáu bảy, tám chín hai ba vừa chuyển năm triệu đồng.',
  },
];

export type AiProviderId =
  | 'gemini'
  | 'openai'
  | 'openrouter'
  | 'groq'
  | 'deepseek'
  | 'anthropic'
  | 'huggingface'
  | 'cohere'
  | 'mistral'
  | 'together'
  | 'custom';

export type RoutingMode = 'priority' | 'round_robin';

export type KeyStatus = 'active' | 'cooldown' | 'disabled' | 'expired' | 'error' | 'empty';

export interface AiProviderPreset {
  id: AiProviderId;
  name: string;
  url: string;
  quota: string;
  defaultModel: string;
  defaultEndpoint?: string;
}

export const AI_PROVIDER_PRESETS: Record<AiProviderId, AiProviderPreset> = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    url: 'https://aistudio.google.com/apikey',
    quota: '500 lượt/ngày',
    defaultModel: 'gemini-3.1-flash-lite',
  },
  groq: {
    id: 'groq',
    name: 'Groq',
    url: 'https://console.groq.com/keys',
    quota: '~150 lượt/ngày',
    defaultModel: 'llama-3.3-70b-versatile',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter Free',
    url: 'https://openrouter.ai/keys',
    quota: '50 lượt/ngày',
    defaultModel: 'meta-llama/llama-3.2-3b-instruct:free',
  },
  huggingface: {
    id: 'huggingface',
    name: 'Hugging Face',
    url: 'https://huggingface.co/settings/tokens',
    quota: 'Free Tier',
    defaultModel: 'Qwen/Qwen2.5-7B-Instruct',
  },
  cohere: {
    id: 'cohere',
    name: 'Cohere Trial',
    url: 'https://dashboard.cohere.com/api-keys',
    quota: 'Trial',
    defaultModel: 'command-r-08-2024',
  },
  mistral: {
    id: 'mistral',
    name: 'Mistral Free',
    url: 'https://console.mistral.ai/api-keys',
    quota: 'Free Tier',
    defaultModel: 'mistral-small-latest',
  },
  together: {
    id: 'together',
    name: 'Together Free',
    url: 'https://api.together.xyz/settings/api-keys',
    quota: 'Free Credit',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI (GPT)',
    url: 'https://platform.openai.com/api-keys',
    quota: 'Pay/Free Credit',
    defaultModel: 'gpt-4o-mini',
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    url: 'https://platform.deepseek.com/api_keys',
    quota: 'API Key',
    defaultModel: 'deepseek-chat',
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    url: 'https://console.anthropic.com/settings/keys',
    quota: 'Claude API',
    defaultModel: 'claude-3-5-haiku-latest',
  },
  custom: {
    id: 'custom',
    name: 'Custom Endpoint (OpenAI)',
    url: 'https://platform.openai.com/docs/api-reference',
    quota: 'Tự cấu hình',
    defaultModel: 'gpt-4o-mini',
    defaultEndpoint: 'https://api.openai.com/v1/chat/completions',
  },
};

export interface ApiKeySlot {
  slot: number;
  id: string;
  provider: AiProviderId;
  name: string;
  url: string;
  quota: string;
  key: string;
  priority: number;
  enabled: boolean;
  status: KeyStatus;
  savedAt?: string;
  customUrl?: string;
  model?: string;
  cooldownUntil?: number;
}

export const INITIAL_API_KEYS: ApiKeySlot[] = [
  { slot: 1, id: 'slot_1', provider: 'gemini', name: 'Google Gemini', url: AI_PROVIDER_PRESETS.gemini.url, quota: AI_PROVIDER_PRESETS.gemini.quota, key: '', priority: 1, enabled: true, status: 'empty', model: AI_PROVIDER_PRESETS.gemini.defaultModel, customUrl: '' },
  { slot: 2, id: 'slot_2', provider: 'groq', name: 'Groq', url: AI_PROVIDER_PRESETS.groq.url, quota: AI_PROVIDER_PRESETS.groq.quota, key: '', priority: 2, enabled: true, status: 'empty', model: AI_PROVIDER_PRESETS.groq.defaultModel, customUrl: '' },
  { slot: 3, id: 'slot_3', provider: 'openrouter', name: 'OpenRouter Free', url: AI_PROVIDER_PRESETS.openrouter.url, quota: AI_PROVIDER_PRESETS.openrouter.quota, key: '', priority: 3, enabled: true, status: 'empty', model: AI_PROVIDER_PRESETS.openrouter.defaultModel, customUrl: '' },
  { slot: 4, id: 'slot_4', provider: 'huggingface', name: 'Hugging Face', url: AI_PROVIDER_PRESETS.huggingface.url, quota: AI_PROVIDER_PRESETS.huggingface.quota, key: '', priority: 4, enabled: true, status: 'empty', model: AI_PROVIDER_PRESETS.huggingface.defaultModel, customUrl: '' },
  { slot: 5, id: 'slot_5', provider: 'cohere', name: 'Cohere Trial', url: AI_PROVIDER_PRESETS.cohere.url, quota: AI_PROVIDER_PRESETS.cohere.quota, key: '', priority: 5, enabled: true, status: 'empty', model: AI_PROVIDER_PRESETS.cohere.defaultModel, customUrl: '' },
  { slot: 6, id: 'slot_6', provider: 'mistral', name: 'Mistral Free', url: AI_PROVIDER_PRESETS.mistral.url, quota: AI_PROVIDER_PRESETS.mistral.quota, key: '', priority: 6, enabled: true, status: 'empty', model: AI_PROVIDER_PRESETS.mistral.defaultModel, customUrl: '' },
  { slot: 7, id: 'slot_7', provider: 'together', name: 'Together Free', url: AI_PROVIDER_PRESETS.together.url, quota: AI_PROVIDER_PRESETS.together.quota, key: '', priority: 7, enabled: true, status: 'empty', model: AI_PROVIDER_PRESETS.together.defaultModel, customUrl: '' },
];

export const VERIFIED_YOUTUBE_MAP: Record<string, { videoId: string; title: string }> = {
  'anh nhớ em': { videoId: 'SPn106LGnjU', title: 'Anh Nhớ Em - Tuấn Hưng [OFFICIAL MV HD]' },
  'tây du ký': { videoId: 'lsQEf6W4B1w', title: 'Tây Du Ký 1986 - Tập 1 (Hầu Vương xuất thế)' },
  'không môn đăng hộ đối': { videoId: 'UVLCI5e4a_E', title: 'KHÔNG MÔN ĐĂNG HỘ ĐỐI - NGUYỄN VĨ | THÁI HỌC' },
};

export const FISHING_SPOTS = [
  { name: 'Hồ Câu Cá Giải Trí Bình Tân', district: 'Bình Tân', dist: '1.8 km', note: 'Cá tra, rô phi, Đường Số 7 KCN Vĩnh Lộc' },
  { name: 'Hồ Câu Cá Xuân Hương', district: 'Bình Tân', dist: '2.4 km', note: 'Câu đài cá chép, trôi, Hẻm 543 Hương Lộ 2' },
  { name: 'Khu Câu Cá Sinh Thái Bình Chánh', district: 'Bình Chánh', dist: '4.7 km', note: 'Không gian rộng thoáng, Trần Văn Giàu' },
  { name: 'Điểm Câu Kênh Tham Lương', district: 'Tân Phú', dist: '5.1 km', note: 'Câu tự nhiên ven bờ thoáng mát' },
];
