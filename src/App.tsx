import React, { useState, useEffect, useRef, useCallback } from 'react';
import './App.css';
import { loadTripFromCloud, saveTripToCloud, subscribeTripCloud, type CloudTripPayload } from './firestoreSync';

export type TransportType = 'flight' | 'bus' | 'subway' | 'ferry' | 'walk' | 'car';

interface TravelActivity {
  id: string;
  date: string; // 시작 날짜 YYYY-MM-DD
  title: string;
  location: string; // 구글 지도 검색용 장소명
  startTime: number; // 0 ~ 23.5 (0.5 단위)
  duration: number;  // 0.5 단위 (24시간 초과 가능 -> 다음날/다다음날로 이어짐)
  color: string;
  isTransport?: boolean; // 교통이동 여부 (true면 이동경로 계산 시 출발/도착 장소에서 제외)
  transportType?: TransportType;
  isRentalCar?: boolean; // 렌터카 대여 기간 여부 (true면 해당 기간 동안 자동차 이동 자동 적용)
  imageUrl?: string; // 호버 오버레이 대표 이미지 URL (선택 사항)
}

interface TripPlan {
  id: string;
  startDate: string;
  endDate: string;
  regionHint: string;
  displayStartHour: number;
  displayEndHour: number;
  colorOrder: string[];
  colorLabels: Record<string, string>;
  activities: TravelActivity[];
}

interface SyncedTripData {
  exists?: boolean;
  updatedAt?: number;
  activeTripId?: string;
  trips?: TripPlan[];
  // 구버전 단일 여행 데이터 하위 호환
  startDate?: string;
  endDate?: string;
  regionHint?: string;
  displayStartHour?: number;
  displayEndHour?: number;
  colorOrder?: string[];
  colorLabels?: Record<string, string>;
  activities?: TravelActivity[];
}

type TransitMode = 'r' | 'w' | 'd'; // r: 대중교통, w: 도보, d: 자동차
type SyncStatus = 'loading' | 'synced' | 'saving' | 'offline';

const DEFAULT_COLORS = ['#FF6B6B', '#4D96FF', '#6BCB77', '#FFD93D', '#9B59B6', '#F39C12'];
const DEFAULT_COLOR_LABELS: Record<string, string> = {
  '#FF6B6B': '맛집',
  '#4D96FF': '관광',
  '#6BCB77': '숙소',
  '#FFD93D': '쇼핑',
  '#9B59B6': '액티비티',
  '#F39C12': '카페/휴식',
};

const TRANSPORT_ITEMS: {
  type: TransportType;
  icon: string;
  label: string;
  defaultDuration: number;
  color: string;
}[] = [
  { type: 'flight', icon: '✈️', label: '비행기', defaultDuration: 2, color: '#339af0' },
  { type: 'bus', icon: '🚌', label: '버스', defaultDuration: 1, color: '#20c997' },
  { type: 'subway', icon: '🚇', label: '지하철', defaultDuration: 1, color: '#7950f2' },
  { type: 'ferry', icon: '⛴️', label: '배', defaultDuration: 1.5, color: '#1098ad' },
  { type: 'walk', icon: '🚶', label: '걷기', defaultDuration: 0.5, color: '#495057' },
  { type: 'car', icon: '🚗', label: '자동차', defaultDuration: 0.5, color: '#e67700' },
];

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

// 주요 일본·동아시아 공항/도시 좌표 및 표준시 오프셋(UTC+) 데이터베이스
interface GeoAirportInfo {
  name: string;
  lat: number;
  lon: number;
  tzOffset: number;
  keywords: string[];
}

const AIRPORT_COORDS: GeoAirportInfo[] = [
  { name: '시즈오카 공항 (FSZ)', lat: 34.7961, lon: 138.1894, tzOffset: 9, keywords: ['시즈오카', '후지', '하마마쓰', '이즈', 'fsz', 'shizuoka'] },
  { name: '도쿄 하네다/나리타 (TYO)', lat: 35.6762, lon: 139.6503, tzOffset: 9, keywords: ['도쿄', '하네다', '나리타', '신주쿠', '시부야', '요코하마', '하코네', 'hnd', 'nrt', 'tokyo'] },
  { name: '오사카 간사이/이타미 (KIX)', lat: 34.4347, lon: 135.2441, tzOffset: 9, keywords: ['오사카', '간사이', '이타미', '교토', '고베', '나라', 'kix', 'itm', 'osaka', 'kyoto'] },
  { name: '후쿠오카 공항 (FUK)', lat: 33.5859, lon: 130.4507, tzOffset: 9, keywords: ['후쿠오카', '하카타', '유후인', '벳푸', '구마모토', '나가사키', '규슈', 'fuk', 'fukuoka'] },
  { name: '삿포로 신치토세 (CTS)', lat: 42.7752, lon: 141.6923, tzOffset: 9, keywords: ['삿포로', '신치토세', '오타루', '홋카이도', '북해도', '비에이', 'cts', 'sapporo'] },
  { name: '오키나와 나하 (OKA)', lat: 26.1958, lon: 127.6458, tzOffset: 9, keywords: ['오키나와', '나하', '미야코', '이시가키', 'oka', 'okinawa', 'naha'] },
  { name: '나고야 주부 (NGO)', lat: 34.8584, lon: 136.8054, tzOffset: 9, keywords: ['나고야', '주부', '다카야마', '시라카와고', 'ngo', 'nagoya'] },
  { name: '다카마쓰 공항 (TAK)', lat: 34.2142, lon: 134.0156, tzOffset: 9, keywords: ['다카마쓰', '시코쿠', '마쓰야마', '도쿠시마', 'tak', 'takamatsu'] },
  { name: '센다이 공항 (SDJ)', lat: 38.1397, lon: 140.9169, tzOffset: 9, keywords: ['센다이', '도호쿠', '아오모리', 'sdj', 'sendai'] },
  { name: '히로시마 공항 (HIJ)', lat: 34.4361, lon: 132.9194, tzOffset: 9, keywords: ['히로시마', '미야지마', '오카야마', 'hij', 'hiroshima'] },
  { name: '인천/김포 공항 (ICN)', lat: 37.4602, lon: 126.4407, tzOffset: 9, keywords: ['인천', '김포', '서울', '제주', '부산', '김해', 'icn', 'gmp', 'pus'] },
  { name: '타이베이 타오위안 (TPE)', lat: 25.0797, lon: 121.2342, tzOffset: 8, keywords: ['타이베이', '대만', '타오위안', '가오슝', 'tpe', 'taipei'] },
];

function detectReferenceAirport(activities: TravelActivity[], regionHint: string): GeoAirportInfo {
  for (const act of activities) {
    if (act.isTransport) continue;
    const text = `${act.title} ${act.location}`.toLowerCase();
    if (text.includes('공항') || text.includes('airport')) {
      const matched = AIRPORT_COORDS.find(ap => ap.keywords.some(kw => text.includes(kw)));
      if (matched) return matched;
    }
  }
  for (const act of activities) {
    if (act.isTransport) continue;
    const text = `${act.title} ${act.location}`.toLowerCase();
    const matched = AIRPORT_COORDS.find(ap => ap.keywords.some(kw => text.includes(kw)));
    if (matched) return matched;
  }
  const hintLower = regionHint.toLowerCase();
  const hintMatched = AIRPORT_COORDS.find(ap => ap.keywords.some(kw => hintLower.includes(kw)));
  if (hintMatched) return hintMatched;

  return AIRPORT_COORDS[1];
}


// 지역별 추천 맛집(아침/점심/저녁), 야경 명소, 식후 이자카야/디저트 데이터베이스
interface RecommendedSpot {
  title: string;
  location: string;
  lat: number;
  lon: number;
  category: 'meal' | 'sight' | 'after_meal';
  mealSlot?: 'breakfast' | 'lunch' | 'dinner';
  isNightView?: boolean;
  duration: number;
  transportFromPrev: TransportType;
}

interface RegionPoiCatalog {
  keywords: string[];
  centerLat: number;
  centerLon: number;
  spots: RecommendedSpot[];
}

// Haversine 거리 계산 (km)
function getDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return 6371 * c;
}

// 도보 예상 시간(분) 계산: 도심 보행 평균 4.5km/h (우회 계수 1.25 반영 -> 도보 30분 = 직선 약 1.8km 이내)
function estimateWalkMinutes(distKm: number): number {
  return Math.round(distKm * 1.25 * (60 / 4.5));
}

// 대중교통 예상 시간(분) 계산: 대기/환승 12분 + 평균 표정속도 32km/h (우회 계수 1.25 반영)
// 자동차 예상 이동 시간(분) 계산: 도심/국도 평균 42km/h (우회 계수 1.25 + 출차/주차 5분)
function estimateDriveMinutes(distKm: number): number {
  if (distKm <= 0.5) return 5;
  return Math.max(6, Math.round(5 + distKm * 1.25 * (60 / 42)));
}

// 일정 객체가 렌터카 대여 일정인지 판별
function isRentalCarActivity(act: TravelActivity): boolean {
  if (act.isTransport) return false;
  if (act.isRentalCar) return true;
  const text = `${act.title} ${act.location}`.toLowerCase();
  return /렌터카|렌트카|rental\s*car|rent-a-car/i.test(text);
}

// 특정 절대 시간 구간 [startAbsH, endAbsH]이 렌터카 대여 기간과 겹치는지 확인
function isWindowCoveredByRentalCar(
  activities: TravelActivity[],
  startAbsH: number,
  endAbsH: number
): boolean {
  const midAbsH = (startAbsH + endAbsH) / 2;
  return activities.some(act => {
    if (!isRentalCarActivity(act)) return false;
    const rStart = dateToDayNum(act.date) * 24 + act.startTime;
    const rEnd = rStart + act.duration;
    return midAbsH >= rStart - 0.01 && midAbsH <= rEnd + 0.01;
  });
}

// 대표 이미지 SVG 일러스트 fallback 생성 (외부 이미지 실패 시에도 깨짐 없이 깔끔하게 표시)
function buildFallbackSvgDataUri(title: string, categoryLabel: string, bgColor: string): string {
  const safeTitle = (title || '여행 일정').slice(0, 18).replace(/[<>&"']/g, '');
  const safeCat = (categoryLabel || '일정').slice(0, 12).replace(/[<>&"']/g, '');
  const c1 = bgColor || '#339af0';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240" viewBox="0 0 480 240">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${c1}" stop-opacity="0.92"/>
        <stop offset="100%" stop-color="#1e293b" stop-opacity="0.95"/>
      </linearGradient>
    </defs>
    <rect width="480" height="240" fill="url(#g)"/>
    <circle cx="410" cy="50" r="70" fill="#ffffff" fill-opacity="0.08"/>
    <circle cx="70" cy="200" r="90" fill="#ffffff" fill-opacity="0.06"/>
    <rect x="24" y="24" width="96" height="26" rx="13" fill="#ffffff" fill-opacity="0.22"/>
    <text x="72" y="41" font-family="sans-serif" font-size="13" font-weight="bold" fill="#ffffff" text-anchor="middle">${safeCat}</text>
    <text x="24" y="135" font-family="sans-serif" font-size="26" font-weight="bold" fill="#ffffff">${safeTitle}</text>
    <text x="24" y="168" font-family="sans-serif" font-size="14" fill="#e2e8f0">대표 장소 미리보기</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// 국기/지도/문장 등 부적절한 파일명 필터링 헬퍼
function isUnwantedThumbUrl(url: string): boolean {
  const lower = decodeURIComponent(url).toLowerCase();
  return /flag_of_|emblem_of_|coat_of_arms|map_of_|location_map|ukiyo-e|hokusai|hiroshige/i.test(lower);
}

// 검색 키워드 정제 (전망대/세계유산센터 등 접미사 제거 및 핵심 지명 추출)
function buildSearchCandidates(rawKeyword: string): string[] {
  const cleaned = rawKeyword
    .replace(/\(더블클릭.*?\)/g, '')
    .replace(/\[.*?\]/g, '')
    .replace(/\d+차\s*숙소/g, '')
    .trim();
  if (!cleaned) return [];

  const list: string[] = [cleaned];
  const stripped = cleaned
    .replace(/전망대|세계유산센터|유메테라스|대교|공원|역|공항/g, '')
    .replace(/일본|시즈오카현|시즈오카시/g, '')
    .trim();
  if (stripped && stripped !== cleaned && stripped.length >= 2) {
    list.push(stripped);
  }
  return list;
}

// 장소별 전용 대표 사진 우선 매칭 (꿈의 대교, 후지산 세계유산센터, 미호노 마쓰바라 현대 풍경, 니혼다이라 전망대 등)
const CURATED_PLACE_PHOTOS: { keywords: string[]; url: string }[] = [
  {
    keywords: ['꿈의 대교', '꿈의대교', '유메노오하시', 'yume no ohashi'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/1b/080103_hakkai_fuji.jpg/640px-080103_hakkai_fuji.jpg',
  },
  {
    keywords: ['후지산 세계유산센터', '세계유산센터', '후지산 세계 유산 센터', 'fuji world heritage'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/f/f8/Mount_Fuji_and_Lake_Kawaguchi_early_morning.jpg/640px-Mount_Fuji_and_Lake_Kawaguchi_early_morning.jpg',
  },
  {
    keywords: ['미호노마쓰바라', '미호노 마쓰바라', 'miho no matsubara', 'mihonomatsubara'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/Miho_no_Matsubara_and_Mount_Fuji_2014.jpg/640px-Miho_no_Matsubara_and_Mount_Fuji_2014.jpg',
  },
  {
    keywords: ['니혼다이라', '유메테라스', 'nihondaira'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/c/c8/Nihondaira_Yume_Terrace_20181104.jpg/640px-Nihondaira_Yume_Terrace_20181104.jpg',
  },
  {
    keywords: ['아라쿠라야마', '센겐', '추레이토', '아라쿠라', 'arakurayama', 'chureito', 'sengen'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/41/Chureito_Pagoda_and_Mount_Fuji_2019.jpg/640px-Chureito_Pagoda_and_Mount_Fuji_2019.jpg',
  },
  {
    keywords: ['가와구치코', '오시노핫카이', '야마나카코', '하코네', '아시노코', 'kawaguchiko', 'hakone'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/5/5e/Lake_Kawaguchi_and_Mount_Fuji_2014.jpg/640px-Lake_Kawaguchi_and_Mount_Fuji_2014.jpg',
  },
  {
    keywords: ['도톤보리', '난바', '신사이바시', '우메다', 'dotonbori', 'namba'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/0a/Dotonbori_in_Osaka_2018.jpg/640px-Dotonbori_in_Osaka_2018.jpg',
  },
  {
    keywords: ['기요미즈', '청수사', '후시미', '아라시야마', '금각사', '교토', 'kyoto'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/42/Kiyomizu-dera_in_Kyoto-r.jpg/640px-Kiyomizu-dera_in_Kyoto-r.jpg',
  },
  {
    keywords: ['도쿄 타워', '시부야', '신주쿠', '아사쿠사', '센소지', 'tokyo'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/5/58/Tokyo_Tower_and_around_Skyscrapers.jpg/640px-Tokyo_Tower_and_around_Skyscrapers.jpg',
  },
  {
    keywords: ['시라이토', '폭포', '다누키코', '후지산', '후지노미야', 'fuji'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/1b/080103_hakkai_fuji.jpg/640px-080103_hakkai_fuji.jpg',
  },
  {
    keywords: ['슨푸성', '오사카성', '성', '신사'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/45/Sunpu_Castle_Tatsumi_Yagura_2010.jpg/640px-Sunpu_Castle_Tatsumi_Yagura_2010.jpg',
  },
  {
    keywords: ['공항', '입국', '출국', 'airport', '비행기'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/4e/Mt._Fuji_Shizuoka_Airport_Terminal_Building_2015.jpg/640px-Mt._Fuji_Shizuoka_Airport_Terminal_Building_2015.jpg',
  },
  {
    keywords: ['렌터카', '렌트카', 'rental', '자동차'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/6/6d/Toyota_Yaris_Hybrid_%28XP210%29_IMG_4226.jpg/640px-Toyota_Yaris_Hybrid_%28XP210%29_IMG_4226.jpg',
  },
  {
    keywords: ['숙소', '호텔', '료칸', '체크인', 'hotel', 'tomo fuji'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3e/Hotel_room_in_Japan.jpg/640px-Hotel_room_in_Japan.jpg',
  },
  {
    keywords: ['오뎅', '라멘', '스시', '맛집', '야키니쿠', '식당', '이자카야', '햄버그', '덮밥'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/e/ec/Shizuoka_oden.jpg/640px-Shizuoka_oden.jpg',
  },
  {
    keywords: ['쇼핑', '이온몰', '유니클로', 'parche', '파르셰', '백화점', '시장'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/2f/Shizuoka_Station_North_Exit_2018.jpg/640px-Shizuoka_Station_North_Exit_2018.jpg',
  },
  {
    keywords: ['카페', '커피', '디저트', '말차', '파르페'],
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/45/A_small_cup_of_coffee.JPG/640px-A_small_cup_of_coffee.JPG',
  },
];

function getCuratedPhotoUrl(act: TravelActivity, categoryLabel: string): string {
  if (act.imageUrl && act.imageUrl.trim()) {
    return act.imageUrl.trim();
  }
  const text = `${act.title} ${act.location} ${categoryLabel}`.toLowerCase();
  const matched = CURATED_PLACE_PHOTOS.find(item => item.keywords.some(kw => text.includes(kw)));
  if (matched) return matched.url;
  return buildFallbackSvgDataUri(getEffectiveActivityTitle(act), categoryLabel, act.color);
}


function estimateTransitMinutes(distKm: number): number {
  if (distKm <= 1.2) return estimateWalkMinutes(distKm);
  return Math.round(12 + distKm * 1.25 * (60 / 32));
}

// 주요 세부 지역/역/숙소/관광지 좌표 사전 (시즈오카현 내 후지시·누마즈·시즈오카시·시미즈 등 세부 거점 정밀 분리)
interface LocalAnchorCoord {
  keywords: string[];
  lat: number;
  lon: number;
  label: string;
}

const KNOWN_LOCAL_ANCHORS: LocalAnchorCoord[] = [
  // 시즈오카시 내 세부 거점 분리 (파르셰/역 ~ 코코호텔 시즈오카 약 850m / 도보 13분 반영)
  { keywords: ['코코호텔 시즈오카', '코코 호텔 시즈오카', 'koko hotel 시즈오카', 'koko hotel shizuoka'], lat: 34.9762, lon: 138.3812, label: '코코호텔 시즈오카' },
  { keywords: ['시즈오카 parche', '시즈오카 파르셰', '파르셰', 'parche'], lat: 34.9718, lon: 138.3888, label: '시즈오카 파르셰' },
  { keywords: ['유니클로 시즈오카'], lat: 34.9742, lon: 138.3854, label: '유니클로 시즈오카' },
  { keywords: ['아오바 오뎅거리', '아오바'], lat: 34.9746, lon: 138.3832, label: '아오바 오뎅거리' },
  // 후지시 / 요시와라 / 신후지 / 후지노미야 권역
  { keywords: ['tomo fuji', 'tomofuji', '토모 후지', '토모후지', '요시와라', 'yoshiwara', '후지시', 'fuji city'], lat: 35.1507, lon: 138.6856, label: '후지 요시와라' },
  { keywords: ['신후지', 'shin-fuji', 'shinfuji', '후지역', 'fuji station'], lat: 35.1421, lon: 138.6632, label: '후지역' },
  { keywords: ['꿈의 대교', '꿈의대교', '유메노오하시', 'yume no ohashi'], lat: 35.1753, lon: 138.6697, label: '후지산 꿈의 대교' },
  { keywords: ['후지노미야', 'fujinomiya', '시라이토'], lat: 35.2248, lon: 138.6152, label: '후지노미야' },
  // 누마즈 / 미시마 권역
  { keywords: ['누마즈', 'numazu', 'koko hotel 누마즈', '코코호텔 누마즈'], lat: 35.1032, lon: 138.8598, label: '누마즈역' },
  { keywords: ['미시마', 'mishima'], lat: 35.1264, lon: 138.9107, label: '미시마역' },
  // 시즈오카시 / 시미즈 권역
  { keywords: ['시즈오카역', '신시즈오카', '고후쿠초', '슨푸성', 'shizuoka station', '시즈오카'], lat: 34.9717, lon: 138.3891, label: '시즈오카역' },
  { keywords: ['시미즈', 'shimizu', '미호노마쓰바라', '에스펄스'], lat: 35.0235, lon: 138.4892, label: '시미즈역' },
  { keywords: ['니혼다이라', 'nihondaira', '도쇼구'], lat: 34.9748, lon: 138.4658, label: '니혼다이라' },
];

const REGION_POI_CATALOGS: RegionPoiCatalog[] = [
  {
    keywords: ['시즈오카', '후지', '하마마쓰', '이즈', 'fsz', 'shizuoka', '꿈의 대교', '요시와라', 'tomo fuji', '누마즈', 'koko hotel', '코코호텔'],
    centerLat: 34.9717,
    centerLon: 138.3891,
    spots: [
      // 후지시 / 요시와라역(MR. TOMO FUJI 도보 5~15분권) 실제 반경 1.8km 이내 식당들
      { title: '요시와라혼초 모닝 키사텐', location: '요시와라혼초역 카페', lat: 35.1582, lon: 138.6858, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '요시와라 상점가 베이커리 조식', location: '후지시 요시와라 상점가 카페', lat: 35.1595, lon: 138.6865, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '요시와라역 앞 모닝 커피 & 토스트', location: '요시와라역 앞 카페', lat: 35.1445, lon: 138.6845, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '후지 쓰케나폴리탄 점심', location: '요시와라혼초 쓰케나폴리탄 맛집', lat: 35.1588, lon: 138.6860, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '요시와라 소바 & 돈카츠 점심', location: '후지시 요시와라 정식집', lat: 35.1565, lon: 138.6850, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '요시와라 라멘 & 교자 런치', location: '요시와라 라멘 전문점', lat: 35.1530, lon: 138.6848, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '요시와라 야키니쿠 & 호르몬 저녁', location: '요시와라혼초 야키니쿠', lat: 35.1590, lon: 138.6862, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '후지시 로컬 이자카야 & 꼬치 저녁', location: '요시와라역 먹자골목', lat: 35.1575, lon: 138.6855, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '요시와라 스시 & 해산물 정식 저녁', location: '후지시 요시와라 스시집', lat: 35.1552, lon: 138.6868, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '요시와라혼초 야간 이자카야 한잔', location: '요시와라혼초 이자카야 바', lat: 35.1585, lon: 138.6859, category: 'after_meal', duration: 1.5, transportFromPrev: 'walk' },
      { title: '후지시 화과자 & 말차 디저트', location: '요시와라 디저트 카페', lat: 35.1598, lon: 138.6863, category: 'after_meal', duration: 1, transportFromPrev: 'walk' },

      // 누마즈역(KOKO HOTEL 도보 5~15분권) 실제 반경 1.8km 이내 식당들
      { title: '누마즈역 모닝 베이커리 & 커피', location: '누마즈역 안테나 카페', lat: 35.1035, lon: 138.8602, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '누마즈 나카미세 모닝 키사텐', location: '누마즈 나카미세 상점가 카페', lat: 35.1008, lon: 138.8588, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '누마즈역 앞 전갱이 튀김 정식 점심', location: '누마즈역 남쪽 맛집거리', lat: 35.1018, lon: 138.8595, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '누마즈항 신선 카이센동 점심', location: '누마즈항 미나토 신센칸', lat: 35.0875, lon: 138.8565, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '누마즈 로컬 라멘 & 교자 점심', location: '누마즈 오테마치 라멘', lat: 35.1002, lon: 138.8592, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '누마즈역 스시 & 사시미 저녁', location: '누마즈역 앞 스시집', lat: 35.1025, lon: 138.8605, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '누마즈 야키토리 & 오뎅 저녁', location: '누마즈 나카미세 이자카야', lat: 35.1012, lon: 138.8590, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '누마즈 야간 이자카야 한잔', location: '누마즈역 북쪽 이자카야', lat: 35.1045, lon: 138.8600, category: 'after_meal', duration: 1.5, transportFromPrev: 'walk' },
      { title: '누마즈 심해 푸딩 & 디저트 카페', location: '누마즈 디저트 카페', lat: 35.0995, lon: 138.8585, category: 'after_meal', duration: 1, transportFromPrev: 'walk' },

      // 후지시/누마즈 권역에서 대중교통 1시간 30분 이내 주간 관광지
      { title: '후지산 꿈의 대교 전망 산책', location: '후지산 꿈의 대교', lat: 35.1753, lon: 138.6697, category: 'sight', duration: 2, transportFromPrev: 'bus' },
      { title: '후지산 세계유산센터', location: '시즈오카현 후지산 세계유산센터', lat: 35.2230, lon: 138.6105, category: 'sight', duration: 2, transportFromPrev: 'subway' },
      { title: '시라이토 폭포', location: '시라이토 폭포', lat: 35.3133, lon: 138.5875, category: 'sight', duration: 2, transportFromPrev: 'bus' },
      { title: '다누키코 호수 산책', location: '다누키코 호수', lat: 35.3492, lon: 138.5458, category: 'sight', duration: 2, transportFromPrev: 'bus' },
      { title: '누마즈항 전망 수문 뷰오', location: '누마즈항 대형 전망 수문 뷰오', lat: 35.0842, lon: 138.8552, category: 'sight', duration: 1.5, transportFromPrev: 'bus' },
      { title: '미시마 스카이워크 대현수교', location: '미시마 스카이워크', lat: 35.1583, lon: 138.9839, category: 'sight', duration: 2.5, transportFromPrev: 'bus' },

      // 시즈오카역 / 슨푸성 / 니혼다이라 / 시미즈 권역 (시즈오카역 숙박/체류 시 도보 30분 이내 식당)
      { title: '시즈오카역 모닝 카페 조식', location: '시즈오카역 파르셰 모닝', lat: 34.9719, lon: 138.3888, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '오테마치 브런치 & 커피', location: '시즈오카 오테마치 카페', lat: 34.9752, lon: 138.3845, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '사와야카 햄버그 런치', location: '사와야카 신시즈오카 세노바점', lat: 34.9756, lon: 138.3879, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '시즈오카 오뎅거리 저녁', location: '아오바 오뎅거리', lat: 34.9739, lon: 138.3834, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '아오바 이자카야 & 꼬치', location: '아오바 요코초 이자카야', lat: 34.9741, lon: 138.3838, category: 'after_meal', duration: 1.5, transportFromPrev: 'walk' },
      { title: '나나야 말차 디저트 카페', location: '나나야 시즈오카점', lat: 34.9751, lon: 138.3812, category: 'after_meal', duration: 1, transportFromPrev: 'walk' },
      { title: '슨푸성 공원 산책', location: '슨푸성 공원', lat: 34.9791, lon: 138.3831, category: 'sight', duration: 1.5, transportFromPrev: 'walk' },
      { title: '니혼다이라 유메테라스', location: '니혼다이라 유메테라스', lat: 34.9748, lon: 138.4658, category: 'sight', duration: 2, transportFromPrev: 'bus' },
      { title: '미호노마쓰바라 해변', location: '미호노마쓰바라', lat: 34.9942, lon: 138.5236, category: 'sight', duration: 2, transportFromPrev: 'bus' },
    ],
  },
  {
    keywords: ['도쿄', '하네다', '나리타', '신주쿠', '시부야', '요코하마', '하코네', 'hnd', 'nrt', 'tokyo'],
    centerLat: 35.6895,
    centerLon: 139.6917,
    spots: [
      { title: '신주쿠 모닝 토스트 & 커피', location: '신주쿠역 베이커리 카페', lat: 35.6908, lon: 139.7004, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '니시신주쿠 오니기리 아침식사', location: '신주쿠 니시구치 오니기리', lat: 35.6919, lon: 139.6989, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '신주쿠 라멘 & 돈카츠 점심', location: '신주쿠 니시구치 맛집거리', lat: 35.6934, lon: 139.6982, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '신주쿠 카레 & 함박 점심', location: '신주쿠 3초메 맛집', lat: 35.6912, lon: 139.7040, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '신주쿠 오모이데요코초 꼬치', location: '오모이데요코초', lat: 35.6929, lon: 139.6995, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '규카츠 모토무라 저녁', location: '규카츠 모토무라 신주쿠점', lat: 35.6916, lon: 139.7013, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '골든가이 이자카야 한잔', location: '신주쿠 골든가이', lat: 35.6942, lon: 139.7046, category: 'after_meal', duration: 1.5, transportFromPrev: 'walk' },
      { title: '신주쿠 파르페 & 디저트', location: '신주쿠 디저트 카페', lat: 35.6905, lon: 139.7018, category: 'after_meal', duration: 1, transportFromPrev: 'walk' },
      { title: '메이지 신궁 & 하라주쿠', location: '메이지 신궁', lat: 35.6764, lon: 139.6993, category: 'sight', duration: 2, transportFromPrev: 'walk' },
      { title: '시부야 스카이 전망대', location: '시부야 스카이', lat: 35.6584, lon: 139.7022, category: 'sight', isNightView: true, duration: 2, transportFromPrev: 'subway' },
      { title: '도쿄 타워 & 롯폰기 야경', location: '도쿄 타워', lat: 35.6586, lon: 139.7454, category: 'sight', isNightView: true, duration: 2, transportFromPrev: 'subway' },
      { title: '아사쿠사 센소지 & 나카미세', location: '센소지', lat: 35.7148, lon: 139.7967, category: 'sight', duration: 2, transportFromPrev: 'subway' },
    ],
  },
  {
    keywords: ['오사카', '간사이', '이타미', '교토', '고베', '나라', 'kix', 'itm', 'osaka', 'kyoto'],
    centerLat: 34.6687,
    centerLon: 135.5013,
    spots: [
      { title: '난바 모닝 토스트 & 커피', location: '난바 워크 카페', lat: 34.6669, lon: 135.5011, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '쿠로몬 시장 해산물 아침', location: '쿠로몬 시장', lat: 34.6654, lon: 135.5063, category: 'meal', mealSlot: 'breakfast', duration: 1.5, transportFromPrev: 'walk' },
      { title: '난바 이치란 라멘 점심', location: '이치란 도톤보리점', lat: 34.6691, lon: 135.5030, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '신사이바시 규카츠 점심', location: '규카츠 모토무라 난바점', lat: 34.6675, lon: 135.5002, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '도톤보리 타코야키 & 오코노미야키', location: '도톤보리', lat: 34.6687, lon: 135.5013, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '우라난바 야키니쿠 저녁', location: '우라난바 먹자골목', lat: 34.6650, lon: 135.5035, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '호젠지 요코초 이자카야', location: '호젠지 요코초', lat: 34.6672, lon: 135.5023, category: 'after_meal', duration: 1.5, transportFromPrev: 'walk' },
      { title: '난바 푸딩 & 스위트 카페', location: '난바 디저트 카페', lat: 34.6662, lon: 135.5015, category: 'after_meal', duration: 1, transportFromPrev: 'walk' },
      { title: '신세카이 & 츠텐카쿠 전망', location: '츠텐카쿠', lat: 34.6525, lon: 135.5063, category: 'sight', duration: 2, transportFromPrev: 'walk' },
      { title: '오사카성 천수각 산책', location: '오사카성', lat: 34.6873, lon: 135.5262, category: 'sight', duration: 2, transportFromPrev: 'subway' },
      { title: '우메다 스카이빌딩 야경', location: '우메다 스카이빌딩', lat: 34.7059, lon: 135.4904, category: 'sight', isNightView: true, duration: 2, transportFromPrev: 'subway' },
    ],
  },
  {
    keywords: ['후쿠오카', '하카타', '유후인', '벳푸', '구마모토', '나가사키', '규슈', 'fuk', 'fukuoka'],
    centerLat: 33.5902,
    centerLon: 130.4207,
    spots: [
      { title: '하카타 크루아상 모닝', location: '일 포르노 델 미뇽 하카타', lat: 33.5903, lon: 130.4201, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '하카타 명란덮밥 아침식사', location: '원조 하카타 멘타이쥬', lat: 33.5919, lon: 130.4044, category: 'meal', mealSlot: 'breakfast', duration: 1.5, transportFromPrev: 'walk' },
      { title: '하카타 잇푸도 라멘 점심', location: '하카타역 라멘거리', lat: 33.5900, lon: 130.4212, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '기온 우동 & 덮밥 점심', location: '타이라 우동', lat: 33.5861, lon: 130.4158, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '하카타 모츠나베 저녁', location: '하카타역 모츠나베거리', lat: 33.5897, lon: 130.4206, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '나카스 포장마차(야타이) 거리', location: '나카스 야타이', lat: 33.5915, lon: 130.4071, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '하카타 이자카야 & 하이볼', location: '하카타역 이자카야', lat: 33.5892, lon: 130.4218, category: 'after_meal', duration: 1.5, transportFromPrev: 'walk' },
      { title: '하카타 말차 디저트 카페', location: '하카타 디저트 카페', lat: 33.5906, lon: 130.4195, category: 'after_meal', duration: 1, transportFromPrev: 'walk' },
      { title: '캐널시티 하카타 산책', location: '캐널시티 하카타', lat: 33.5898, lon: 130.4108, category: 'sight', duration: 2, transportFromPrev: 'walk' },
      { title: '오호리 공원 & 후쿠오카 성터', location: '오호리 공원', lat: 33.5860, lon: 130.3764, category: 'sight', duration: 2, transportFromPrev: 'subway' },
      { title: '후쿠오카 타워 야경', location: '후쿠오카 타워', lat: 33.5933, lon: 130.3515, category: 'sight', isNightView: true, duration: 2, transportFromPrev: 'bus' },
    ],
  },
  {
    keywords: ['삿포로', '신치토세', '오타루', '홋카이도', '북해도', '비에이', 'cts', 'sapporo'],
    centerLat: 43.0586,
    centerLon: 141.3536,
    spots: [
      { title: '오도리 베이커리 모닝 커피', location: '오도리역 카페', lat: 43.0601, lon: 141.3545, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '니조 시장 카이센동 아침', location: '니조 시장', lat: 43.0581, lon: 141.3592, category: 'meal', mealSlot: 'breakfast', duration: 1.5, transportFromPrev: 'walk' },
      { title: '삿포로 스프카레 점심', location: '스아게 플러스', lat: 43.0565, lon: 141.3526, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '삿포로 미소라멘 점심', location: '원조 삿포로 라멘 요코초', lat: 43.0548, lon: 141.3542, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '스스키노 징기스칸 양고기 저녁', location: '스스키노역', lat: 43.0554, lon: 141.3533, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '타누키코지 해산물 저녁', location: '타누키코지 상점가', lat: 43.0574, lon: 141.3510, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '스스키노 이자카야 한잔', location: '스스키노 이자카야 골목', lat: 43.0549, lon: 141.3528, category: 'after_meal', duration: 1.5, transportFromPrev: 'walk' },
      { title: '삿포로 시메 파르페 디저트', location: '삿포로 시메 파르페 카페', lat: 43.0558, lon: 141.3538, category: 'after_meal', duration: 1, transportFromPrev: 'walk' },
      { title: '오도리 공원 & 삿포로 TV타워', location: '오도리 공원', lat: 43.0598, lon: 141.3512, category: 'sight', duration: 2, transportFromPrev: 'walk' },
      { title: '모이와야마 전망대 야경', location: '모이와야마 로프웨이', lat: 43.0230, lon: 141.3223, category: 'sight', isNightView: true, duration: 2, transportFromPrev: 'bus' },
    ],
  },
  {
    keywords: ['오키나와', '나하', '미야코', '이시가키', 'oka', 'okinawa', 'naha'],
    centerLat: 26.2145,
    centerLon: 127.6850,
    spots: [
      { title: '포크 타마고 오니기리 아침', location: '포크타마고 오니기리 마키시시장점', lat: 26.2149, lon: 127.6887, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '국제거리 모닝 카페 조식', location: '국제거리 모닝 카페', lat: 26.2135, lon: 127.6838, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
      { title: '마키시 공설시장 해산물 점심', location: '제1마키시 공설시장', lat: 26.2147, lon: 127.6890, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '국제거리 오키나와 소바 점심', location: '나하 국제거리 소바집', lat: 26.2140, lon: 127.6845, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
      { title: '국제거리 스테이크 저녁', location: '나하 국제거리', lat: 26.2153, lon: 127.6869, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '나하 포장마차촌 저녁', location: '국제거리 야타이무라', lat: 26.2158, lon: 127.6897, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
      { title: '국제거리 이자카야 & 아와모리', location: '국제거리 이자카야', lat: 26.2150, lon: 127.6860, category: 'after_meal', duration: 1.5, transportFromPrev: 'walk' },
      { title: '블루씰 아이스크림 디저트', location: '국제거리 블루씰 카페', lat: 26.2144, lon: 127.6855, category: 'after_meal', duration: 1, transportFromPrev: 'walk' },
      { title: '슈리성 공원 산책', location: '슈리성', lat: 26.2170, lon: 127.7195, category: 'sight', duration: 2, transportFromPrev: 'subway' },
    ],
  },
];

function resolveCategoryColors(colorOrder: string[], colorLabels: Record<string, string>) {
  const findColorByKeywords = (kws: string[], fallbackIdx: number) => {
    const matched = colorOrder.find(c => {
      const lbl = (colorLabels[c] || '').toLowerCase();
      return kws.some(k => lbl.includes(k));
    });
    return matched || colorOrder[fallbackIdx % colorOrder.length] || DEFAULT_COLORS[0];
  };

  return {
    mealColor: findColorByKeywords(['맛집', '식사', '음식', '먹거리', '이자카야', '디저트', '카페', 'food'], 0),
    sightColor: findColorByKeywords(['관광', '명소', '투어', '액티비티', '쇼핑', 'sight'], 1),
  };
}

// 기준 좌표 주변에 반경 내 등록 후보가 부족할 때 기준 위치(숙소·관광지) 바로 인근 도보 10~20분 거리의 현지 코스를 생성
function buildDynamicLocalSpots(
  anchorLat: number,
  anchorLon: number,
  regionLabel: string
): RecommendedSpot[] {
  const cleanRegion = (regionLabel || '현지')
    .replace(/일본|Japan/gi, '')
    .trim() || '여행지';

  return [
    { title: `${cleanRegion} 인근 모닝 카페`, location: `${cleanRegion} 근처 모닝 카페`, lat: anchorLat + 0.004, lon: anchorLon + 0.004, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 인근 베이커리 조식`, location: `${cleanRegion} 근처 베이커리`, lat: anchorLat - 0.003, lon: anchorLon + 0.005, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 인근 킷사텐 모닝`, location: `${cleanRegion} 근처 킷사텐`, lat: anchorLat + 0.005, lon: anchorLon - 0.003, category: 'meal', mealSlot: 'breakfast', duration: 1, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 인근 정식 & 덮밥 점심`, location: `${cleanRegion} 근처 식당`, lat: anchorLat + 0.006, lon: anchorLon + 0.003, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 인근 라멘 & 교자 점심`, location: `${cleanRegion} 근처 라멘집`, lat: anchorLat - 0.004, lon: anchorLon - 0.004, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 인근 특산 요리 점심`, location: `${cleanRegion} 근처 맛집`, lat: anchorLat + 0.003, lon: anchorLon - 0.006, category: 'meal', mealSlot: 'lunch', duration: 1.5, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 인근 야키니쿠 저녁`, location: `${cleanRegion} 근처 야키니쿠`, lat: anchorLat - 0.005, lon: anchorLon + 0.004, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 인근 해산물 & 정식 저녁`, location: `${cleanRegion} 근처 식당가`, lat: anchorLat + 0.004, lon: anchorLon + 0.006, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 인근 향토 요리 저녁`, location: `${cleanRegion} 근처 본점 식당`, lat: anchorLat - 0.006, lon: anchorLon - 0.003, category: 'meal', mealSlot: 'dinner', duration: 1.5, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 인근 이자카야 한잔`, location: `${cleanRegion} 근처 이자카야`, lat: anchorLat + 0.003, lon: anchorLon + 0.003, category: 'after_meal', duration: 1.5, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 인근 디저트 & 말차 카페`, location: `${cleanRegion} 근처 디저트 카페`, lat: anchorLat - 0.003, lon: anchorLon + 0.002, category: 'after_meal', duration: 1, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 인근 나이트 카페 & 바`, location: `${cleanRegion} 근처 바`, lat: anchorLat + 0.002, lon: anchorLon - 0.004, category: 'after_meal', duration: 1, transportFromPrev: 'walk' },
    { title: `${cleanRegion} 주변 공원 & 산책로`, location: `${cleanRegion} 공원`, lat: anchorLat + 0.025, lon: anchorLon + 0.020, category: 'sight', duration: 2, transportFromPrev: 'bus' },
    { title: `${cleanRegion} 주변 역사 신사 & 거리`, location: `${cleanRegion} 신사`, lat: anchorLat - 0.030, lon: anchorLon + 0.025, category: 'sight', duration: 2, transportFromPrev: 'subway' },
    { title: `${cleanRegion} 주변 전망대`, location: `${cleanRegion} 전망대`, lat: anchorLat + 0.035, lon: anchorLon - 0.028, category: 'sight', isNightView: true, duration: 2, transportFromPrev: 'bus' },
    { title: `${cleanRegion} 주변 전통 시장 투어`, location: `${cleanRegion} 시장`, lat: anchorLat - 0.018, lon: anchorLon - 0.022, category: 'sight', duration: 2, transportFromPrev: 'walk' },
  ];
}

function generateRecommendedItinerary(trip: TripPlan): TravelActivity[] {
  const dates = getDateRange(trip.startDate, trip.endDate);
  if (dates.length === 0) return [...trip.activities];

  const refAirport = detectReferenceAirport(trip.activities, trip.regionHint);
  const searchPoolText = `${trip.regionHint} ${refAirport.name} ${trip.activities
    .map(a => `${a.title} ${a.location}`)
    .join(' ')}`.toLowerCase();

  const matchedCatalog = REGION_POI_CATALOGS.find(cat =>
    cat.keywords.some(kw => searchPoolText.includes(kw))
  );

  const baseSpotPool = matchedCatalog ? matchedCatalog.spots : [];
  const defaultCenterLat = matchedCatalog ? matchedCatalog.centerLat : refAirport.lat;
  const defaultCenterLon = matchedCatalog ? matchedCatalog.centerLon : refAirport.lon;

  const { mealColor, sightColor } = resolveCategoryColors(trip.colorOrder, trip.colorLabels);

  const result: TravelActivity[] = trip.activities.map(a => ({ ...a }));

  const isLodgingActivity = (act: TravelActivity) =>
    !act.isTransport && !isRentalCarActivity(act) &&
    (act.duration >= 10 || /숙소|호텔|체크인|료칸|hotel|tomo fuji/i.test(`${act.title} ${act.location}`));

  const isSightseeingActivity = (act: TravelActivity) => {
    if (act.isTransport || isLodgingActivity(act)) return false;
    if (/공항|출국|귀국|역|신칸센|airport|station/i.test(`${act.title} ${act.location}`)) return false;
    const lbl = (trip.colorLabels[act.color] || '').toLowerCase();
    if (/관광|명소|투어|액티비티|쇼핑|sight/i.test(lbl)) return true;
    const text = `${act.title} ${act.location}`.toLowerCase();
    return baseSpotPool.some(
      s => s.category === 'sight' && (text.includes(s.location.toLowerCase()) || text.includes(s.title.toLowerCase()))
    );
  };

  // 텍스트로부터 정확한 좌표와 지역명 추출 (숙소/관광지/공항 모두 지원)
  const lookupCoordsForActivity = (
    act: TravelActivity
  ): { lat: number; lon: number; label: string } | null => {
    const text = `${act.title} ${act.location}`.toLowerCase().replace(/\s+/g, ' ');
    const compactText = text.replace(/\s+/g, '');

    // 1) 세부 거점 좌표 사전 우선 매칭 (후지시 TOMO FUJI, 요시와라, 누마즈 KOKO HOTEL, 시즈오카역 등)
    for (const anchor of KNOWN_LOCAL_ANCHORS) {
      if (
        anchor.keywords.some(kw => {
          const kLow = kw.toLowerCase();
          return text.includes(kLow) || compactText.includes(kLow.replace(/\s+/g, ''));
        })
      ) {
        return { lat: anchor.lat, lon: anchor.lon, label: anchor.label };
      }
    }

    // 2) 카탈로그 내 등록된 장소 좌표 매칭
    const matchedSpot = baseSpotPool.find(
      s => text.includes(s.location.toLowerCase()) || text.includes(s.title.toLowerCase())
    );
    if (matchedSpot) {
      return {
        lat: matchedSpot.lat,
        lon: matchedSpot.lon,
        label: act.location.trim() || matchedSpot.location,
      };
    }

    // 3) 공항 매칭
    if (text.includes('공항') || text.includes('airport')) {
      const matchedAp = AIRPORT_COORDS.find(ap => ap.keywords.some(kw => text.includes(kw)));
      if (matchedAp) {
        return { lat: matchedAp.lat, lon: matchedAp.lon, label: matchedAp.name.split(' ')[0] };
      }
    }

    return null;
  };

  // 전날 밤부터 이어진 연박 숙소(예: Day 1 20:30 ~ Day 2 09:00)까지 포함해
  // 해당 시각(dayNum, targetStartH)에 가장 최근에 머물던 기준 위치(관광지 또는 숙소)를 정확히 추적
  const resolveAnchorInfo = (
    dayNum: number,
    targetStartH: number
  ): { lat: number; lon: number; isAtSight: boolean; areaLabel: string; prevEndAbsH: number | null } => {
    const targetAbsH = dayNum * 24 + targetStartH;

    // 1. 현재 시각에 진행 중인 관광지 일정이 있으면 그 관광지 좌표를 최우선 기준 적용
    const ongoingSight = result.find(act => {
      if (!isSightseeingActivity(act)) return false;
      const actStart = dateToDayNum(act.date) * 24 + act.startTime;
      const actEnd = actStart + act.duration;
      return actStart <= targetAbsH && targetAbsH <= actEnd + 0.5;
    });

    if (ongoingSight) {
      const found = lookupCoordsForActivity(ongoingSight);
      if (found) {
        return {
          lat: found.lat,
          lon: found.lon,
          isAtSight: true,
          areaLabel: found.label,
          prevEndAbsH: dateToDayNum(ongoingSight.date) * 24 + ongoingSight.startTime + ongoingSight.duration,
        };
      }
    }

    // 2. targetAbsH 이전에 종료된 모든 비-교통 일정(전날 밤 체크인해서 오늘 아침 체크아웃한 숙소 포함!) 중 가장 최근 일정 탐색
    const completedBefore = result
      .filter(act => !act.isTransport)
      .map(act => {
        const actStart = dateToDayNum(act.date) * 24 + act.startTime;
        const actEnd = actStart + act.duration;
        return { act, actStart, actEnd };
      })
      .filter(item => item.actEnd <= targetAbsH + 0.01)
      .sort((a, b) => b.actEnd - a.actEnd);

    if (completedBefore.length > 0) {
      const latest = completedBefore[0];
      const found = lookupCoordsForActivity(latest.act);
      if (found) {
        return {
          lat: found.lat,
          lon: found.lon,
          isAtSight: isSightseeingActivity(latest.act),
          areaLabel: found.label,
          prevEndAbsH: latest.actEnd,
        };
      }
    }

    // 3. 아직 종료된 일정이 없다면 현재 머물고 있는 숙소(예: 체크아웃 직전)를 기준으로 좌표 탐색
    const activeLodging = result.find(act => {
      if (!isLodgingActivity(act)) return false;
      const actStart = dateToDayNum(act.date) * 24 + act.startTime;
      const actEnd = actStart + act.duration;
      return actStart <= targetAbsH && targetAbsH <= actEnd + 2;
    });

    if (activeLodging) {
      const found = lookupCoordsForActivity(activeLodging);
      if (found) {
        return {
          lat: found.lat,
          lon: found.lon,
          isAtSight: false,
          areaLabel: found.label,
          prevEndAbsH: null,
        };
      }
    }

    return {
      lat: defaultCenterLat,
      lon: defaultCenterLon,
      isAtSight: false,
      areaLabel: trip.regionHint || refAirport.name.split(' ')[0],
      prevEndAbsH: null,
    };
  };

  // 기존 일반 일정 및 숙소 체크아웃/체크인 시간과 겹치지 않도록 검사
  const isSlotOccupied = (dayNum: number, startH: number, endH: number): boolean => {
    const targetStart = dayNum * 24 + startH;
    const targetEnd = dayNum * 24 + endH;

    return result.some(act => {
      if (isRentalCarActivity(act)) return false;
      const actStart = dateToDayNum(act.date) * 24 + act.startTime;
      const actEnd = actStart + act.duration;

      if (isLodgingActivity(act)) {
        const checkoutDay = Math.floor((actEnd - 0.01) / 24);
        const checkinDay = Math.floor(actStart / 24);
        if (dayNum === checkoutDay && targetStart < actEnd) return true;
        if (dayNum === checkinDay && targetEnd > actStart) return true;
        return false;
      }

      return Math.max(targetStart, actStart) < Math.min(targetEnd, actEnd);
    });
  };

  const getDayActiveWindow = (dateStr: string, dayIdx: number): { minHour: number; maxHour: number } => {
    const dayNum = dateToDayNum(dateStr);
    let minHour = Math.max(trip.displayStartHour, 8);
    let maxHour = Math.min(trip.displayEndHour, 22);

    // 전날 체크인해서 오늘 아침에 끝나는 숙소가 있다면 체크아웃 시간 이후부터 일정 시작
    const morningCheckout = result.find(act => {
      if (!isLodgingActivity(act)) return false;
      const actEnd = dateToDayNum(act.date) * 24 + act.startTime + act.duration;
      const endDay = Math.floor((actEnd - 0.01) / 24);
      return endDay === dayNum;
    });
    if (morningCheckout) {
      const actEnd = dateToDayNum(morningCheckout.date) * 24 + morningCheckout.startTime + morningCheckout.duration;
      const checkoutHourOfDay = actEnd - dayNum * 24;
      if (checkoutHourOfDay > minHour && checkoutHourOfDay < 15) {
        minHour = checkoutHourOfDay;
      }
    }

    if (dayIdx === 0) {
      const arrivalActs = result
        .filter(a => !a.isTransport && !isLodgingActivity(a) && dateToDayNum(a.date) === dayNum)
        .sort((a, b) => a.startTime - b.startTime);
      if (arrivalActs.length > 0) {
        const firstEnd = arrivalActs[0].startTime + arrivalActs[0].duration;
        if (firstEnd >= minHour && firstEnd < 21) {
          minHour = Math.ceil(firstEnd * 2) / 2;
        }
      }
    }

    if (dayIdx === dates.length - 1) {
      const departureActs = result
        .filter(
          a =>
            !a.isTransport &&
            !isLodgingActivity(a) &&
            dateToDayNum(a.date) === dayNum &&
            (/공항|출국|귀국|역|신칸센|airport|station/i.test(`${a.title} ${a.location}`) || a.startTime >= 14)
        )
        .sort((a, b) => b.startTime - a.startTime);
      if (departureActs.length > 0 && departureActs[0].startTime > minHour + 1) {
        maxHour = Math.min(maxHour, departureActs[0].startTime - 0.5);
      }
    }

    const checkinToday = result.find(
      a =>
        !a.isTransport &&
        dateToDayNum(a.date) === dayNum &&
        a.startTime >= 17 &&
        isLodgingActivity(a)
    );
    if (checkinToday) {
      maxHour = Math.min(maxHour, checkinToday.startTime);
    }

    return { minHour, maxHour };
  };

  let cursor = 0;
  const usedSpots = new Set<string>(result.map(a => `${a.title}|${a.location}`));

  const pickSpotWithRules = (
    category: 'meal' | 'sight' | 'after_meal',
    anchorInfo: { lat: number; lon: number; areaLabel: string },
    options: {
      preferredMeal?: 'breakfast' | 'lunch' | 'dinner';
      isAfterSunset: boolean;
      requireNightView?: boolean;
      maxTravelMinutes: number;
    }
  ): { spot: RecommendedSpot; travelMinutes: number; effectiveMode: TransportType } | null => {
    // 1단계: 실제 카탈로그에서 기준 위치(숙소 또는 관광지)로부터 이동시간 제한(도보 30분 / 대중교통 90분) 이내인 스팟만 먼저 엄격 필터링
    const catalogFiltered = baseSpotPool.filter(s => {
      if (s.category !== category) return false;
      if (options.requireNightView && !s.isNightView) return false;
      const distKm = getDistanceKm(anchorInfo.lat, anchorInfo.lon, s.lat, s.lon);
      const tMin =
        category === 'meal' || category === 'after_meal'
          ? estimateWalkMinutes(distKm)
          : estimateTransitMinutes(distKm);
      return tMin <= options.maxTravelMinutes;
    });

    // 카탈로그에 해당 기준 위치 주변(도보 30분 이내 등) 후보가 있을 때만 카탈로그 사용, 없으면 기준 위치 바로 인근 동적 로컬 스팟 사용
    const candidateSource =
      catalogFiltered.length > 0
        ? catalogFiltered
        : buildDynamicLocalSpots(anchorInfo.lat, anchorInfo.lon, anchorInfo.areaLabel).filter(s => {
            if (s.category !== category) return false;
            if (options.requireNightView && !s.isNightView) return false;
            const distKm = getDistanceKm(anchorInfo.lat, anchorInfo.lon, s.lat, s.lon);
            const tMin =
              category === 'meal' || category === 'after_meal'
                ? estimateWalkMinutes(distKm)
                : estimateTransitMinutes(distKm);
            return tMin <= options.maxTravelMinutes;
          });

    if (candidateSource.length === 0) return null;

    let candidates = candidateSource;
    if (category === 'meal' && options.preferredMeal) {
      const mealMatch = candidateSource.filter(s => s.mealSlot === options.preferredMeal);
      if (mealMatch.length > 0) candidates = mealMatch;
    }

    // 한 번 추천된 식당/장소는 가급적 제외
    const unused = candidates.filter(s => !usedSpots.has(`${s.title}|${s.location}`));
    const pool = unused.length > 0 ? unused : candidates;

    const chosen = pool[cursor++ % pool.length];
    usedSpots.add(`${chosen.title}|${chosen.location}`);

    const distKm = getDistanceKm(anchorInfo.lat, anchorInfo.lon, chosen.lat, chosen.lon);
    if (category === 'meal' || category === 'after_meal') {
      return {
        spot: chosen,
        travelMinutes: Math.max(5, Math.min(30, estimateWalkMinutes(distKm))),
        effectiveMode: 'walk',
      };
    }

    const walkMin = estimateWalkMinutes(distKm);
    if (walkMin <= 20) {
      return { spot: chosen, travelMinutes: Math.max(5, walkMin), effectiveMode: 'walk' };
    }
    return {
      spot: chosen,
      travelMinutes: Math.max(15, estimateTransitMinutes(distKm)),
      effectiveMode: chosen.transportFromPrev === 'walk' ? 'subway' : chosen.transportFromPrev,
    };
  };

  const insertTransportConnector = (
    dayNum: number,
    prevEndHour: number,
    nextStartHour: number,
    mode: TransportType,
    travelMinutes: number
  ) => {
    const gap = nextStartHour - prevEndHour;
    if (gap < 0.5) return;
    const rentalCovered = isWindowCoveredByRentalCar(
      result,
      dayNum * 24 + prevEndHour,
      dayNum * 24 + nextStartHour
    );
    const finalMode: TransportType = rentalCovered ? 'car' : mode;
    const finalMinutes = rentalCovered ? Math.max(5, Math.round(travelMinutes * 0.65)) : travelMinutes;
    const meta = getTransportMeta(finalMode);
    const desiredHours =
      typeof travelMinutes === 'number' && travelMinutes > 0
        ? Math.max(0.5, Math.ceil(travelMinutes / 30) * 0.5)
        : 0.5;
    const connDuration = Math.min(gap, desiredHours, 1.5);
    const connStart = nextStartHour - connDuration;
    result.push({
      id: Math.random().toString(36).substring(2, 9),
      date: dayNumToDate(dayNum),
      title: `${meta.label} 이동`,
      location: `${finalMinutes}분`,
      startTime: connStart,
      duration: connDuration,
      color: meta.color,
      isTransport: true,
      transportType: meta.type,
    });
  };

  dates.forEach((dateStr, dayIdx) => {
    const dayNum = dateToDayNum(dateStr);
    const { minHour, maxHour } = getDayActiveWindow(dateStr, dayIdx);
    if (maxHour - minHour < 1.5) return;

    const { sunsetHour } = calculateSunTimes1Min(
      dateStr,
      refAirport.lat,
      refAirport.lon,
      refAirport.tzOffset
    );

    const dailyBlueprint: {
      targetHour: number;
      category: 'meal' | 'sight' | 'after_meal';
      mealSlot?: 'breakfast' | 'lunch' | 'dinner';
    }[] = [
      { targetHour: 8.5, category: 'meal', mealSlot: 'breakfast' },
      { targetHour: 10.0, category: 'sight' },
      { targetHour: 12.5, category: 'meal', mealSlot: 'lunch' },
      { targetHour: 14.5, category: 'sight' },
      { targetHour: 18.0, category: 'meal', mealSlot: 'dinner' },
      { targetHour: 20.0, category: 'after_meal' },
    ];

    for (const slotSpec of dailyBlueprint) {
      const candidateStarts: number[] = [];
      for (let offset = 0; offset <= 1.5; offset += 0.5) {
        candidateStarts.push(slotSpec.targetHour + offset);
        if (offset > 0) candidateStarts.push(slotSpec.targetHour - offset);
      }

      const defaultDur = slotSpec.category === 'sight' ? 2 : 1.5;
      let placedStart: number | null = null;
      for (const cand of candidateStarts) {
        if (cand < minHour || cand + defaultDur > maxHour) continue;
        if (!isSlotOccupied(dayNum, cand, cand + defaultDur)) {
          placedStart = cand;
          break;
        }
      }

      if (placedStart === null) continue;

      const isAfterSunset = placedStart >= sunsetHour;
      const anchorInfo = resolveAnchorInfo(dayNum, placedStart);

      let picked: { spot: RecommendedSpot; travelMinutes: number; effectiveMode: TransportType } | null = null;

      if (slotSpec.category === 'meal') {
        picked = pickSpotWithRules('meal', anchorInfo, {
          preferredMeal: slotSpec.mealSlot,
          isAfterSunset,
          maxTravelMinutes: 30,
        });
      } else if (slotSpec.category === 'after_meal') {
        if (isAfterSunset) {
          picked =
            pickSpotWithRules('sight', anchorInfo, {
              isAfterSunset: true,
              requireNightView: true,
              maxTravelMinutes: 30,
            }) ||
            pickSpotWithRules('after_meal', anchorInfo, {
              isAfterSunset: true,
              maxTravelMinutes: 30,
            });
        } else {
          picked = pickSpotWithRules('after_meal', anchorInfo, {
            isAfterSunset: false,
            maxTravelMinutes: 30,
          });
        }
      } else {
        if (isAfterSunset) {
          picked =
            pickSpotWithRules('sight', anchorInfo, {
              isAfterSunset: true,
              requireNightView: true,
              maxTravelMinutes: 30,
            }) ||
            pickSpotWithRules('after_meal', anchorInfo, {
              isAfterSunset: true,
              maxTravelMinutes: 30,
            });
        } else {
          picked = pickSpotWithRules('sight', anchorInfo, {
            isAfterSunset: false,
            maxTravelMinutes: 90,
          });
        }
      }

      if (!picked) continue;

      const { spot, travelMinutes, effectiveMode } = picked;
      const dur = spot.duration;

      if (placedStart + dur > maxHour || isSlotOccupied(dayNum, placedStart, placedStart + dur)) {
        continue;
      }

      if (anchorInfo.prevEndAbsH !== null) {
        const prevEndInDay = anchorInfo.prevEndAbsH - dayNum * 24;
        if (prevEndInDay >= minHour - 1 && placedStart - prevEndInDay >= 0.5 && placedStart - prevEndInDay <= 2.5) {
          insertTransportConnector(dayNum, prevEndInDay, placedStart, effectiveMode, travelMinutes);
        }
      }

      result.push({
        id: Math.random().toString(36).substring(2, 9),
        date: dateStr,
        title: anchorInfo.isAtSight && spot.category !== 'sight' ? `${spot.title} (관광지 인근)` : spot.title,
        location: spot.location,
        startTime: placedStart,
        duration: dur,
        color: spot.category === 'sight' ? sightColor : mealColor,
        isTransport: false,
      });

      // 저녁/식후 마지막 일정이 끝나고 당일 밤 숙소(체크인 또는 연박 복귀)로 돌아가는 시간 간격이 있으면 귀가 이동수단 연결
      if (slotSpec.category === 'after_meal' || slotSpec.mealSlot === 'dinner') {
        const eveningLodging = result.find(act => {
          if (!isLodgingActivity(act)) return false;
          const actStart = dateToDayNum(act.date) * 24 + act.startTime;
          const actEnd = actStart + act.duration;
          const nightReturnAbs = dayNum * 24 + act.startTime;
          return actStart <= nightReturnAbs && nightReturnAbs < actEnd && act.startTime >= placedStart + dur;
        });
        if (eveningLodging) {
          const returnStartH = eveningLodging.startTime;
          const actEndH = placedStart + dur;
          const hasAlreadyConn = result.some(
            a => a.isTransport && dateToDayNum(a.date) === dayNum && a.startTime >= actEndH - 0.1 && a.startTime < returnStartH
          );
          if (!hasAlreadyConn && returnStartH - actEndH >= 0.5 && returnStartH - actEndH <= 2.0) {
            const hotelCoords = lookupCoordsForActivity(eveningLodging);
            const returnMins = hotelCoords
              ? Math.max(5, Math.min(30, estimateWalkMinutes(getDistanceKm(spot.lat, spot.lon, hotelCoords.lat, hotelCoords.lon))))
              : 10;
            insertTransportConnector(dayNum, actEndH, returnStartH, 'walk', returnMins);
          }
        }
      }
    }
  });

  return result;
}



// 통화 및 실시간 환율 + 3개월 추이 그래프 엔진 (Frankfurter API 연동)
type CurrencyCode = 'JPY' | 'TWD' | 'USD' | 'EUR' | 'THB' | 'SGD' | 'HKD' | 'CNY';

interface CurrencyMeta {
  code: CurrencyCode;
  name: string;
  symbol: string;
  unit: number; // 일본 엔화는 100엔 기준 표시, 나머지는 1단위 기준
  flag: string;
}

const SUPPORTED_CURRENCIES: CurrencyMeta[] = [
  { code: 'JPY', name: '일본 엔 (100엔)', symbol: '¥', unit: 100, flag: '🇯🇵' },
  { code: 'TWD', name: '대만 달러', symbol: 'NT$', unit: 1, flag: '🇹🇼' },
  { code: 'USD', name: '미국 달러', symbol: '$', unit: 1, flag: '🇺🇸' },
  { code: 'EUR', name: '유럽 유로', symbol: '€', unit: 1, flag: '🇪🇺' },
  { code: 'THB', name: '태국 바트', symbol: '฿', unit: 1, flag: '🇹🇭' },
  { code: 'SGD', name: '싱가포르 달러', symbol: 'S$', unit: 1, flag: '🇸🇬' },
  { code: 'HKD', name: '홍콩 달러', symbol: 'HK$', unit: 1, flag: '🇭🇰' },
  { code: 'CNY', name: '중국 위안', symbol: '¥', unit: 1, flag: '🇨🇳' },
];

function detectDefaultCurrency(regionHint: string, airportName: string): CurrencyCode {
  const text = `${regionHint} ${airportName}`.toLowerCase();
  if (/대만|타이베이|가오슝|tpe|taipei|taiwan/.test(text)) return 'TWD';
  if (/미국|하와이|괌|사이판|뉴욕|la|usa|hawaii/.test(text)) return 'USD';
  if (/유럽|파리|로마|런던|스페인|프랑스|이탈리아|독일|스위스|europe/.test(text)) return 'EUR';
  if (/태국|방콕|치앙마이|푸켓|thailand|bangkok/.test(text)) return 'THB';
  if (/싱가포르|singapore/.test(text)) return 'SGD';
  if (/홍콩|hong kong/.test(text)) return 'HKD';
  if (/중국|상하이|베이징|칭다오|china/.test(text)) return 'CNY';
  return 'JPY';
}

interface FxPoint {
  date: string;
  krwValue: number; // unit 기준 원화 환산액 (예: 100엔당 원화)
}

// 날짜별 날씨/기온 조회 엔진 (Open-Meteo 무료 API 연동: 단기 예보 우선, 범위 밖 미래 일정은 작년 동일 날짜 기온/날씨 자동 조회)
interface DailyWeatherInfo {
  date: string;
  icon: string;
  label: string;
  minTemp: number;
  maxTemp: number;
  isForecast: boolean; // true: 실제 기상 예보, false: 예보 범위 밖이라 작년 동일 날짜 기록 표기
  sourceYear?: number;
}

function weatherCodeToIconAndLabel(code: number): { icon: string; label: string } {
  if (code === 0) return { icon: '☀️', label: '맑음' };
  if (code === 1 || code === 2) return { icon: '🌤️', label: '구름조금' };
  if (code === 3) return { icon: '☁️', label: '흐림' };
  if (code === 45 || code === 48) return { icon: '🌫️', label: '안개' };
  if (code >= 51 && code <= 57) return { icon: '🌦️', label: '이슬비' };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return { icon: '🌧️', label: '비' };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { icon: '❄️', label: '눈' };
  if (code >= 95) return { icon: '⛈️', label: '뇌우' };
  return { icon: '🌤️', label: '맑음' };
}

function shiftDateYear(dateStr: string, deltaYears: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const targetYear = y + deltaYears;
  // 윤년 2월 29일 보정
  const safeDay = m === 2 && d === 29 && targetYear % 4 !== 0 ? 28 : d;
  return `${targetYear}-${m.toString().padStart(2, '0')}-${safeDay.toString().padStart(2, '0')}`;
}

// NOAA 천문 공식 기반 특정 날짜·위도·경도의 일출/일몰 시각 계산 (1분 단위 반올림)
function calculateSunTimes1Min(
  dateStr: string,
  lat: number,
  lon: number,
  tzOffset: number
): { sunriseHour: number; sunsetHour: number } {
  const [y, m, d] = dateStr.split('-').map(Number);
  const startOfYear = Date.UTC(y, 0, 1);
  const currentDay = Date.UTC(y, m - 1, d);
  const dayOfYear = Math.floor((currentDay - startOfYear) / 86400000) + 1;

  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;

  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);
  const eqTime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));

  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const zenith = 90.833 * rad;
  const cosHa =
    Math.cos(zenith) / (Math.cos(lat * rad) * Math.cos(decl)) -
    Math.tan(lat * rad) * Math.tan(decl);

  const clampedCosHa = Math.max(-1, Math.min(1, cosHa));
  const ha = Math.acos(clampedCosHa) * deg;

  const sunriseMinutes = 720 - 4 * (lon + ha) - eqTime + tzOffset * 60;
  const sunsetMinutes = 720 - 4 * (lon - ha) - eqTime + tzOffset * 60;

  const sunrise1Min = Math.round(sunriseMinutes);
  const sunset1Min = Math.round(sunsetMinutes);

  return {
    sunriseHour: Math.max(0, Math.min(24, sunrise1Min / 60)),
    sunsetHour: Math.max(0, Math.min(24, sunset1Min / 60)),
  };
}

function formatHourMin(hourFloat: number): string {
  const totalMins = Math.round(hourFloat * 60);
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
}

function normalizeColorOrder(order?: string[]): string[] {
  if (!Array.isArray(order)) return [...DEFAULT_COLORS];
  const valid = order.filter(c => DEFAULT_COLORS.includes(c));
  const missing = DEFAULT_COLORS.filter(c => !valid.includes(c));
  return [...valid, ...missing];
}

function createDefaultTrip(overrides?: Partial<TripPlan>): TripPlan {
  return {
    id: overrides?.id || Math.random().toString(36).substring(2, 9),
    startDate: overrides?.startDate || '2027-01-01',
    endDate: overrides?.endDate || '2027-01-05',
    regionHint: overrides?.regionHint !== undefined ? overrides.regionHint : '일본',
    displayStartHour:
      typeof overrides?.displayStartHour === 'number' ? overrides.displayStartHour : 7,
    displayEndHour:
      typeof overrides?.displayEndHour === 'number' ? overrides.displayEndHour : 24,
    colorOrder: normalizeColorOrder(overrides?.colorOrder),
    colorLabels: overrides?.colorLabels
      ? { ...DEFAULT_COLOR_LABELS, ...overrides.colorLabels }
      : { ...DEFAULT_COLOR_LABELS },
    activities: Array.isArray(overrides?.activities) ? overrides.activities : [],
  };
}

function loadInitialTripsFromLocal(): { trips: TripPlan[]; activeTripId: string } {
  try {
    const savedTripsRaw = localStorage.getItem('travel-planner-trips-v1');
    const savedActiveId = localStorage.getItem('travel-planner-active-trip-id');
    if (savedTripsRaw) {
      const parsed = JSON.parse(savedTripsRaw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const normalized = parsed.map((t: Partial<TripPlan>) => createDefaultTrip(t));
        const active =
          normalized.find(t => t.id === savedActiveId)?.id || normalized[0].id;
        return { trips: normalized, activeTripId: active };
      }
    }
  } catch {
    // ignore
  }

  // 기존 단일 여행 localStorage 데이터 마이그레이션
  let legacyActs: TravelActivity[] = [];
  try {
    const savedActs = localStorage.getItem('japan-trip-activities-v2');
    if (savedActs) legacyActs = JSON.parse(savedActs);
  } catch {
    // ignore
  }
  let legacyOrder = [...DEFAULT_COLORS];
  try {
    const savedOrder = localStorage.getItem('trip-color-order');
    if (savedOrder) legacyOrder = normalizeColorOrder(JSON.parse(savedOrder));
  } catch {
    // ignore
  }
  let legacyLabels = { ...DEFAULT_COLOR_LABELS };
  try {
    const savedLabels = localStorage.getItem('trip-color-labels');
    if (savedLabels) legacyLabels = { ...DEFAULT_COLOR_LABELS, ...JSON.parse(savedLabels) };
  } catch {
    // ignore
  }

  const firstTrip = createDefaultTrip({
    startDate: localStorage.getItem('trip-start-date') || '2027-01-01',
    endDate: localStorage.getItem('trip-end-date') || '2027-01-05',
    regionHint: localStorage.getItem('trip-region-hint') || '일본',
    displayStartHour: parseInt(localStorage.getItem('trip-display-start-hour') || '7', 10) || 7,
    displayEndHour: parseInt(localStorage.getItem('trip-display-end-hour') || '24', 10) || 24,
    colorOrder: legacyOrder,
    colorLabels: legacyLabels,
    activities: legacyActs,
  });

  return { trips: [firstTrip], activeTripId: firstTrip.id };
}

function dateToDayNum(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

function dayNumToDate(dayNum: number): string {
  const dt = new Date(dayNum * 86400000);
  const y = dt.getUTCFullYear();
  const m = (dt.getUTCMonth() + 1).toString().padStart(2, '0');
  const d = dt.getUTCDate().toString().padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getWeekdayIndex(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function getDateRange(start: string, end: string): string[] {
  if (!start || !end) return [];
  const startNum = dateToDayNum(start);
  const endNum = dateToDayNum(end);
  if (isNaN(startNum) || isNaN(endNum) || startNum > endNum) return [];

  const dates: string[] = [];
  for (let n = startNum; n <= endNum; n++) {
    dates.push(dayNumToDate(n));
  }
  return dates;
}

function formatTime(time: number): string {
  const normalized = ((time % 24) + 24) % 24;
  if (time === 24) return '24:00';
  const hrs = Math.floor(normalized);
  const mins = Math.round((normalized - hrs) * 60);
  return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}`;
}

function formatActivityRange(act: TravelActivity): string {
  const startDayNum = dateToDayNum(act.date);
  const totalEndHours = act.startTime + act.duration;
  const dayOffset = Math.floor((totalEndHours - 0.001) / 24);
  const endTimeInDay = totalEndHours - dayOffset * 24;

  if (dayOffset <= 0) {
    return `${formatTime(act.startTime)}~${formatTime(endTimeInDay)}`;
  }
  const endDateStr = dayNumToDate(startDayNum + dayOffset).slice(5);
  return `${act.date.slice(5)} ${formatTime(act.startTime)} ~ ${endDateStr} ${formatTime(endTimeInDay)}`;
}

function enrichQueryForGoogleMaps(rawQuery: string, regionHint: string): string {
  const q = rawQuery.trim();
  if (!q) return '';

  const hasJapaneseOrLatin = /[぀-ヿ一-龯A-Za-z]/.test(q);
  const hasRegionKeyword = /(일본|Japan|도쿄|오사카|교토|후쿠오카|삿포로|오키나와|나고야|시즈오카|후지|하코네|요코하마|나라|고베|다카마쓰|구마모토|유후인|벳푸)/i.test(q);

  if (hasJapaneseOrLatin || hasRegionKeyword) {
    return q;
  }

  const hint = regionHint.trim();
  return hint ? `${hint} ${q}` : `일본 ${q}`;
}


function getEffectiveActivityTitle(activity: TravelActivity): string {
  const rawTitle = (activity.title || '').trim();
  const loc = (activity.location || '').trim();
  const isDefaultPlaceholder =
    !rawTitle ||
    rawTitle === '새 일정' ||
    rawTitle === '새 일정 (더블클릭해 이름 변경)' ||
    rawTitle === '숙소 체크인/숙박 (더블클릭 수정)';

  if (isDefaultPlaceholder && loc) {
    return loc;
  }
  return rawTitle || '새 일정';
}


// 특정 일정 객체에서 좌표와 역/정류장 접근성을 추론하는 헬퍼
function inferActivityCoords(
  act: TravelActivity,
  fallbackLat: number,
  fallbackLon: number,
  allActivities?: TravelActivity[]
): { lat: number; lon: number; isKnown: boolean; needsBusLastMile?: boolean; label: string } {
  let combinedText = `${act.title} ${act.location}`;

  // 동일 숙소명(예: `KOKO HOTEL`)의 다른 날짜 일정에 상세 위치(`코코호텔 시즈오카`)가 적혀 있으면 함께 참조
  if (allActivities && !act.location.trim()) {
    const sibling = allActivities.find(
      other =>
        !other.isTransport &&
        other.id !== act.id &&
        other.location.trim() &&
        getEffectiveActivityTitle(other) === getEffectiveActivityTitle(act)
    );
    if (sibling) {
      combinedText += ` ${sibling.location}`;
    }
  }

  const text = combinedText.toLowerCase().replace(/\s+/g, ' ');
  const compactText = text.replace(/\s+/g, '');

  // 0. 공항은 도시/역 키워드보다 항상 최우선 매칭 (예: '시즈오카 공항'이 '시즈오카역'으로 오인되는 것 방지)
  if (text.includes('공항') || text.includes('airport')) {
    const matchedAp = AIRPORT_COORDS.find(ap => ap.keywords.some(kw => text.includes(kw)));
    if (matchedAp) {
      return {
        lat: matchedAp.lat,
        lon: matchedAp.lon,
        isKnown: true,
        needsBusLastMile: true,
        label: matchedAp.name.split(' ')[0],
      };
    }
  }

  // 버스 환승이 필수인 외곽 관광지 키워드 (역에서 내려 버스로 환승해야 하는 대표 명소들)
  const busLastMileKeywords = [
    '시라이토', '폭포', '니혼다이라', '유메테라스', '도쇼구', '미호노마쓰바라',
    '꿈의 대교', '꿈의대교', '유메노오하시', '다누키코', '스카이워크', '후지산 세계유산',
    '로프웨이', '모이와야마', '아메리칸 빌리지', '만좌모', '츄라우미', '다자이후', '후쿠오카 타워'
  ];
  const needsBus = busLastMileKeywords.some(kw => text.includes(kw) || compactText.includes(kw.replace(/\s+/g, '')));

  for (const anchor of KNOWN_LOCAL_ANCHORS) {
    if (
      anchor.keywords.some(kw => {
        const kLow = kw.toLowerCase();
        return text.includes(kLow) || compactText.includes(kLow.replace(/\s+/g, ''));
      })
    ) {
      return {
        lat: anchor.lat,
        lon: anchor.lon,
        isKnown: true,
        needsBusLastMile: needsBus,
        label: anchor.label,
      };
    }
  }

  for (const cat of REGION_POI_CATALOGS) {
    const matchedSpot = cat.spots.find(
      s => text.includes(s.location.toLowerCase()) || text.includes(s.title.toLowerCase())
    );
    if (matchedSpot) {
      return {
        lat: matchedSpot.lat,
        lon: matchedSpot.lon,
        isKnown: true,
        needsBusLastMile: needsBus || matchedSpot.transportFromPrev === 'bus',
        label: act.location.trim() || matchedSpot.location,
      };
    }
  }


  if (text.includes('이온몰 후지')) {
    return { lat: 35.1528, lon: 138.6515, isKnown: true, needsBusLastMile: true, label: '이온몰 후지' };
  }

  return {
    lat: fallbackLat,
    lon: fallbackLon,
    isKnown: false,
    needsBusLastMile: needsBus,
    label: act.location.trim() || act.title,
  };
}

interface TransitLegPlan {
  mode: TransportType;
  minutes: number;
}

// 출발지 -> 도착지 사이의 이동 수단 시퀀스(단일 또는 환승 다중 구간) 계산
// 예: 버스 + 지하철 환승이면 [{ mode: 'bus', minutes: 15 }, { mode: 'subway', minutes: 35 }] 순서대로 반환
function planTransitLegs(
  fromAct: TravelActivity,
  toAct: TravelActivity,
  defaultLat: number,
  defaultLon: number,
  gapHours: number,
  allActivities?: TravelActivity[],
  isRentalCarPeriod = false
): TransitLegPlan[] {
  const c1 = inferActivityCoords(fromAct, defaultLat, defaultLon, allActivities);
  const c2 = inferActivityCoords(toAct, c1.lat, c1.lon, allActivities);

  const distKm =
    c1.isKnown && c2.isKnown
      ? getDistanceKm(c1.lat, c1.lon, c2.lat, c2.lon)
      : Math.max(0.8, gapHours * 18);

  // 렌터카 대여 기간 중이면 도보/대중교통 환승 대신 자동차(`car`) 단일 이동으로 자동 배정
  if (isRentalCarPeriod) {
    const driveMin =
      c1.isKnown && c2.isKnown
        ? estimateDriveMinutes(distKm)
        : Math.max(10, Math.min(75, Math.round(gapHours * 60 * 0.4)));
    return [{ mode: 'car', minutes: driveMin }];
  }

  const walkMin = estimateWalkMinutes(distKm);

  // 1. 도보 22분(약 1.5km) 이내 가까운 거리면 단일 도보 이동
  if (walkMin <= 22 && !c1.needsBusLastMile && !c2.needsBusLastMile) {
    return [{ mode: 'walk', minutes: Math.max(5, walkMin) }];
  }

  const totalTransitMin =
    c1.isKnown && c2.isKnown
      ? Math.max(15, Math.min(130, estimateTransitMinutes(distKm)))
      : Math.max(20, Math.min(90, Math.round(gapHours * 60 * 0.55)));

  // 2. 환승 구간 판별:
  // Case A: 출발지가 버스 접근 관광지(예: 시라이토 폭포, 니혼다이라, 꿈의 대교 등)이고 도착지가 다른 권역/역세권인 경우 -> 버스 타고 역 이동 후 지하철(전철) 환승!
  if (c1.needsBusLastMile && distKm >= 4.0) {
    const busMins = Math.max(12, Math.min(45, Math.round(totalTransitMin * 0.42)));
    const railMins = Math.max(12, totalTransitMin - busMins);
    if (c2.needsBusLastMile && distKm >= 12.0) {
      // 버스 -> 전철 -> 버스 환승
      const bus2Mins = Math.max(12, Math.round(railMins * 0.4));
      const midRailMins = Math.max(12, railMins - bus2Mins);
      return [
        { mode: 'bus', minutes: busMins },
        { mode: 'subway', minutes: midRailMins },
        { mode: 'bus', minutes: bus2Mins },
      ];
    }
    return [
      { mode: 'bus', minutes: busMins },
      { mode: 'subway', minutes: railMins },
    ];
  }

  // Case B: 출발지가 역세권/숙소이고 도착지가 버스 환승 관광지(예: 숙소 -> 꿈의 대교, 숙소 -> 시라이토 폭포, 숙소 -> 니혼다이라)인 경우
  if (c2.needsBusLastMile) {
    // 거리가 4km 이상이면 전철(지하철)로 이동 후 버스로 환승 (지하철 -> 버스)
    if (distKm >= 4.0) {
      const railMins = Math.max(12, Math.round(totalTransitMin * 0.55));
      const busMins = Math.max(12, totalTransitMin - railMins);
      return [
        { mode: 'subway', minutes: railMins },
        { mode: 'bus', minutes: busMins },
      ];
    }
    // 가까운 버스 직통 구간
    return [{ mode: 'bus', minutes: Math.max(12, totalTransitMin) }];
  }

  // Case C: 일반 도시간/장거리 전철 이동 (지하철 단일)
  return [{ mode: 'subway', minutes: totalTransitMin }];
}

// 빈 이동수단 자동 채우기 함수:
// - 전날 밤 체크인해 당일 아침에 이어지는 연박 숙소 출발 구간도 모두 포함하여 누락 없이 연결
// - 버스+지하철 등 환승이 필요한 경로는 환승 순서대로 연속된 이동수단 블록(각각 소요시간 표시)으로 배치
function autoFillMissingTransports(trip: TripPlan): {
  activities: TravelActivity[];
  addedCount: number;
} {
  const dates = getDateRange(trip.startDate, trip.endDate);
  if (dates.length === 0) return { activities: [...trip.activities], addedCount: 0 };

  const refAirport = detectReferenceAirport(trip.activities, trip.regionHint);
  const searchPoolText = `${trip.regionHint} ${refAirport.name} ${trip.activities
    .map(a => `${a.title} ${a.location}`)
    .join(' ')}`.toLowerCase();
  const matchedCatalog = REGION_POI_CATALOGS.find(cat =>
    cat.keywords.some(kw => searchPoolText.includes(kw))
  );
  const defaultLat = matchedCatalog ? matchedCatalog.centerLat : refAirport.lat;
  const defaultLon = matchedCatalog ? matchedCatalog.centerLon : refAirport.lon;

  const nextActivities: TravelActivity[] = trip.activities.map(a => ({ ...a }));
  let addedCount = 0;

  // 자정을 넘겨 숙박하는 야간 숙소 블록인지 판별 (낮 시간대 1~2시간 체크인/짐보관 일정은 일반 일정처럼 시작~종료 시각 모두 반영)
  const isOvernightSleepBlock = (act: TravelActivity) =>
    !act.isTransport && (act.startTime + act.duration > 24 || act.duration >= 8);

  dates.forEach(dateStr => {
    const dayNum = dateToDayNum(dateStr);
    const dayStartAbs = dayNum * 24;
    const dayEndAbs = (dayNum + 1) * 24;

    interface DayAnchorStop {
      act: TravelActivity;
      startH: number; // 당일 시각 (0~24)
      endH: number;   // 당일 시각 (0~24)
      isOvernightPart?: boolean;
    }

    const dayStops: DayAnchorStop[] = [];

    for (const act of nextActivities) {
      if (act.isTransport || isRentalCarActivity(act)) continue;
      const actAbsStart = dateToDayNum(act.date) * 24 + act.startTime;
      const actAbsEnd = actAbsStart + act.duration;

      if (actAbsEnd <= dayStartAbs || actAbsStart >= dayEndAbs) continue;

      if (isOvernightSleepBlock(act)) {
        // 1) 전날 밤 체크인해서 오늘 아침에 끝나는 숙소 출발 시점 (예: 00:00 ~ 07:30 -> 07:30 출발)
        if (actAbsStart < dayStartAbs && actAbsEnd > dayStartAbs) {
          const morningEndH = Math.min(24, actAbsEnd - dayStartAbs);
          if (morningEndH > 0 && morningEndH < 16) {
            dayStops.push({ act, startH: 0, endH: morningEndH, isOvernightPart: true });
          }
        }
        // 2) 오늘 밤 체크인/복귀하는 숙소 도착 시점 (예: 21:30 ~ -> 21:30 도착)
        if (actAbsStart >= dayStartAbs && actAbsStart < dayEndAbs) {
          const eveningStartH = actAbsStart - dayStartAbs;
          dayStops.push({ act, startH: eveningStartH, endH: 24, isOvernightPart: true });
        }
      } else {
        // 낮 시간대 일정 (예: 14:30~16:00 2차 숙소 체크인 포함) -> 시작(14:30) 도착 및 종료(16:00) 출발 모두 연결!
        const sH = Math.max(0, actAbsStart - dayStartAbs);
        const eH = Math.min(24, actAbsEnd - dayStartAbs);
        if (eH > sH) {
          dayStops.push({ act, startH: sH, endH: eH, isOvernightPart: false });
        }
      }
    }

    dayStops.sort((a, b) => a.startH - b.startH || a.endH - b.endH);

    for (let i = 0; i < dayStops.length - 1; i++) {
      const prev = dayStops[i];
      const next = dayStops[i + 1];

      // 같은 숙소(연박 또는 복사된 동일 숙소)의 아침 출발과 밤 복귀 사이에 낮 일정이 하나도 없는 빈 날(예: Day 6)은 이동수단 생략
      const isSameHotelEmptyDay =
        prev.isOvernightPart &&
        next.isOvernightPart &&
        (prev.act.id === next.act.id ||
          (getEffectiveActivityTitle(prev.act) === getEffectiveActivityTitle(next.act) &&
            (prev.act.location || '').trim() === (next.act.location || '').trim()));
      if (isSameHotelEmptyDay) continue;

      const gapHours = next.startH - prev.endH;
      if (gapHours < 0.5) continue;

      // 이미 해당 구간 사이에 교통이동 블록이 하나라도 겹치거나 존재하면 건너뜀
      const alreadyHasTransport = nextActivities.some(a => {
        if (!a.isTransport) return false;
        const tAbsStart = dateToDayNum(a.date) * 24 + a.startTime;
        const tAbsEnd = tAbsStart + a.duration;
        const tStartH = tAbsStart - dayStartAbs;
        const tEndH = tAbsEnd - dayStartAbs;
        return Math.max(prev.endH, tStartH) < Math.min(next.startH, tEndH);
      });

      if (alreadyHasTransport) continue;

      const rentalActive = isWindowCoveredByRentalCar(
        nextActivities,
        dayStartAbs + prev.endH,
        dayStartAbs + next.startH
      );
      let legs = planTransitLegs(prev.act, next.act, defaultLat, defaultLon, gapHours, nextActivities, rentalActive);
      if (legs.length === 0) continue;

      // 가용 시간(gapHours)의 30분 슬롯 수보다 환승 구간 수가 많으면 상위 구간으로 압축해 절대 다음 일정과 겹치지 않게 보장
      const maxSlotsInGap = Math.max(1, Math.floor((gapHours + 0.001) / 0.5));
      if (legs.length > maxSlotsInGap) {
        const mergedMin = legs.slice(maxSlotsInGap - 1).reduce((s, l) => s + l.minutes, 0);
        legs = [
          ...legs.slice(0, maxSlotsInGap - 1),
          { mode: legs[maxSlotsInGap - 1].mode, minutes: mergedMin },
        ];
      }

      // 전체 이동시간에 비례해 가용 빈 시간(gapHours) 내에 환승 구간들을 순서대로 배치
      const totalMins = legs.reduce((sum, l) => sum + l.minutes, 0);
      const maxUsableHours = Math.min(gapHours, Math.max(0.5 * legs.length, Math.ceil(totalMins / 30) * 0.5));

      // 각 구간(leg)에 최소 0.5시간씩 배분
      const slotUnitsTotal = Math.max(legs.length, Math.round(maxUsableHours * 2));
      const legSlots: number[] = legs.map(() => 1);
      let remainingUnits = slotUnitsTotal - legs.length;

      // 남은 30분 슬롯을 소요시간(분)이 긴 구간부터 배분
      const orderByMins = legs
        .map((l, idx) => ({ idx, mins: l.minutes }))
        .sort((a, b) => b.mins - a.mins);

      let ptr = 0;
      while (remainingUnits > 0 && orderByMins.length > 0) {
        legSlots[orderByMins[ptr % orderByMins.length].idx] += 1;
        remainingUnits--;
        ptr++;
      }

      const totalAllocatedHours = legSlots.reduce((s, u) => s + u * 0.5, 0);
      // 다음 일정 시작 직전에 딱 도착하도록 역산 배치 (여유 시간이 남으면 출발 전 대기)
      let cursorStartH = Math.max(prev.endH, next.startH - totalAllocatedHours);

      legs.forEach((leg, idx) => {
        const meta = getTransportMeta(leg.mode);
        const durH = legSlots[idx] * 0.5;
        nextActivities.push({
          id: Math.random().toString(36).substring(2, 9),
          date: dateStr,
          title: `${meta.label} 이동`,
          location: `${leg.minutes}분`,
          startTime: cursorStartH,
          duration: durH,
          color: meta.color,
          isTransport: true,
          transportType: meta.type,
        });
        cursorStartH += durH;
        addedCount++;
      });
    }
  });

  return { activities: nextActivities, addedCount };
}

function getTransportMeta(type?: TransportType) {
  return TRANSPORT_ITEMS.find(t => t.type === type) || TRANSPORT_ITEMS[1];
}

// 여행 버튼 표시용 짧은 날짜 포맷 ("2027-01-21" -> "27.01.21")
function formatShortTripDate(dateStr: string): string {
  if (!dateStr || dateStr.length < 10) return dateStr || '';
  return `${dateStr.slice(2, 4)}.${dateStr.slice(5, 7)}.${dateStr.slice(8, 10)}`;
}

function App() {
  const initialData = useRef(loadInitialTripsFromLocal());

  // 여러 여행 목록 및 현재 활성화된 여행 ID
  const [trips, setTrips] = useState<TripPlan[]>(initialData.current.trips);
  const [activeTripId, setActiveTripId] = useState<string>(initialData.current.activeTripId);

  // Ctrl+Z (실행 취소) / Ctrl+Y (다시 실행) 히스토리 스택
  const undoStackRef = useRef<TripPlan[][]>([]);
  const redoStackRef = useRef<TripPlan[][]>([]);
  const isApplyingHistoryRef = useRef<boolean>(false);
  const isGestureSnapshotTakenRef = useRef<boolean>(false);
  const [historyCounts, setHistoryCounts] = useState<{ undo: number; redo: number }>({ undo: 0, redo: 0 });

  const syncHistoryCounts = useCallback(() => {
    setHistoryCounts({
      undo: undoStackRef.current.length,
      redo: redoStackRef.current.length,
    });
  }, []);

  const recordUndoSnapshot = useCallback(
    (snapshotTrips: TripPlan[]) => {
      if (isApplyingHistoryRef.current) return;
      const cloned = JSON.parse(JSON.stringify(snapshotTrips)) as TripPlan[];
      undoStackRef.current = [...undoStackRef.current.slice(-49), cloned];
      redoStackRef.current = [];
      syncHistoryCounts();
    },
    [syncHistoryCounts]
  );

  const handleUndo = useCallback(() => {
    if (undoStackRef.current.length === 0) return;
    const previousTrips = undoStackRef.current[undoStackRef.current.length - 1];
    undoStackRef.current = undoStackRef.current.slice(0, -1);

    const currentSnapshot = JSON.parse(JSON.stringify(trips)) as TripPlan[];
    redoStackRef.current = [...redoStackRef.current.slice(-49), currentSnapshot];

    isApplyingHistoryRef.current = true;
    setTrips(previousTrips);
    setSelectedActivityId(null);
    setEditingActivity(null);
    setAutoPlanBackupActivities(null);
    setAutoPlanSummary(null);
    syncHistoryCounts();
    setTimeout(() => {
      isApplyingHistoryRef.current = false;
    }, 0);
  }, [trips, syncHistoryCounts]);

  const handleRedo = useCallback(() => {
    if (redoStackRef.current.length === 0) return;
    const nextTrips = redoStackRef.current[redoStackRef.current.length - 1];
    redoStackRef.current = redoStackRef.current.slice(0, -1);

    const currentSnapshot = JSON.parse(JSON.stringify(trips)) as TripPlan[];
    undoStackRef.current = [...undoStackRef.current.slice(-49), currentSnapshot];

    isApplyingHistoryRef.current = true;
    setTrips(nextTrips);
    setSelectedActivityId(null);
    setEditingActivity(null);
    setAutoPlanBackupActivities(null);
    setAutoPlanSummary(null);
    syncHistoryCounts();
    setTimeout(() => {
      isApplyingHistoryRef.current = false;
    }, 0);
  }, [trips, syncHistoryCounts]);

  // 추천 일정 자동 생성 미리보기 상태 (적용 전 원본 백업 보관 -> 적용/취소 선택 가능)
  const [autoPlanBackupActivities, setAutoPlanBackupActivities] = useState<TravelActivity[] | null>(null);
  const [autoPlanSummary, setAutoPlanSummary] = useState<{
    addedMeals: number;
    addedSights: number;
    addedTransports: number;
  } | null>(null);
  const [autoPlanNotice, setAutoPlanNotice] = useState<string | null>(null);

  // 여행 목록 드롭다운/팝오버 열림 상태 (우측 상단 여행 선택 버튼 클릭 시)
  const [isTripSwitcherOpen, setIsTripSwitcherOpen] = useState<boolean>(false);
  const tripSwitcherRef = useRef<HTMLDivElement | null>(null);

  // "여행 새로 만들기" 모달 상태
  const [isNewTripModalOpen, setIsNewTripModalOpen] = useState<boolean>(false);
  const [newTripStartDate, setNewTripStartDate] = useState<string>('2027-03-01');
  const [newTripEndDate, setNewTripEndDate] = useState<string>('2027-03-05');
  const [newTripRegion, setNewTripRegion] = useState<string>('일본 오사카');

  // 현재 활성 여행 객체
  const activeTrip = trips.find(t => t.id === activeTripId) || trips[0];

  // 현재 활성 여행의 편의 속성들
  const startDate = activeTrip.startDate;
  const endDate = activeTrip.endDate;
  const regionHint = activeTrip.regionHint;
  const displayStartHour = activeTrip.displayStartHour;
  const displayEndHour = activeTrip.displayEndHour;
  const colorOrder = activeTrip.colorOrder;
  const colorLabels = activeTrip.colorLabels;
  const activities = activeTrip.activities;

  // 현재 활성 여행의 일부 속성을 업데이트하는 헬퍼 (드래그 중이 아닐 때 자동 Undo 스냅샷 기록)
  const updateActiveTrip = useCallback(
    (updater: (prev: TripPlan) => TripPlan) => {
      setTrips(prevTrips => {
        if (!isGestureSnapshotTakenRef.current && !isApplyingHistoryRef.current) {
          const cloned = JSON.parse(JSON.stringify(prevTrips)) as TripPlan[];
          undoStackRef.current = [...undoStackRef.current.slice(-49), cloned];
          redoStackRef.current = [];
          setTimeout(() => syncHistoryCounts(), 0);
        }
        return prevTrips.map(t => (t.id === activeTrip.id ? updater(t) : t));
      });
    },
    [activeTrip.id, syncHistoryCounts]
  );

  const setStartDate = (val: string) => updateActiveTrip(t => ({ ...t, startDate: val }));
  const setEndDate = (val: string) => updateActiveTrip(t => ({ ...t, endDate: val }));
  const setRegionHint = (val: string) => updateActiveTrip(t => ({ ...t, regionHint: val }));
  const setDisplayStartHour = (val: number) => updateActiveTrip(t => ({ ...t, displayStartHour: val }));
  const setDisplayEndHour = (val: number) => updateActiveTrip(t => ({ ...t, displayEndHour: val }));
  const setColorOrder = (updater: string[] | ((prev: string[]) => string[])) =>
    updateActiveTrip(t => ({
      ...t,
      colorOrder: typeof updater === 'function' ? updater(t.colorOrder) : updater,
    }));
  const setColorLabels = (
    updater: Record<string, string> | ((prev: Record<string, string>) => Record<string, string>)
  ) =>
    updateActiveTrip(t => ({
      ...t,
      colorLabels: typeof updater === 'function' ? updater(t.colorLabels) : updater,
    }));
  const setActivities = (
    updater: TravelActivity[] | ((prev: TravelActivity[]) => TravelActivity[])
  ) =>
    updateActiveTrip(t => ({
      ...t,
      activities: typeof updater === 'function' ? updater(t.activities) : updater,
    }));

  const visibleHoursCount = Math.max(1, displayEndHour - displayStartHour);
  const visibleSlotsCount = visibleHoursCount * 2;

  // 색깔 구분 칩 드래그 순서 변경 상태
  const [draggingLegendColor, setDraggingLegendColor] = useState<string | null>(null);
  const [dragOverLegendColor, setDragOverLegendColor] = useState<string | null>(null);

  // 범례 칩 더블클릭 인라인 편집 상태
  const [editingLegendColor, setEditingLegendColor] = useState<string | null>(null);
  const [editingLegendText, setEditingLegendText] = useState<string>('');

  // 서버 동기화 상태
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('loading');
  const [lastSyncedTime, setLastSyncedTime] = useState<string>('');
  const lastServerUpdatedAtRef = useRef<number>(0);
  const isInitialLoadedRef = useRef<boolean>(false);
  const skipNextSaveRef = useRef<boolean>(false);

  // 선택된 일정
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null);
  const [selectedSegmentContext, setSelectedSegmentContext] = useState<{
    date: string;
    visStart: number;
    role?: 'checkin' | 'checkout' | 'stay_morning' | 'stay_evening';
  } | null>(null);

  // 마우스 호버 중인 일정
  const [hoveredActivityId, setHoveredActivityId] = useState<string | null>(null);
  const [hoverTooltipPos, setHoverTooltipPos] = useState<{ x: number; y: number } | null>(null);

  // 이동 수단 (기본값: 'r' 대중교통)
  const [transitMode, setTransitMode] = useState<TransitMode>('r');

  // 렌터카 대여 일정 추가 모달 상태
  const [isRentalModalOpen, setIsRentalModalOpen] = useState<boolean>(false);
  const [rentalPickupDate, setRentalPickupDate] = useState<string>('2027-01-22');
  const [rentalPickupHour, setRentalPickupHour] = useState<number>(9);
  const [rentalReturnDate, setRentalReturnDate] = useState<string>('2027-01-24');
  const [rentalReturnHour, setRentalReturnHour] = useState<number>(18);
  const [rentalTitle, setRentalTitle] = useState<string>('렌터카 대여');
  const [rentalLocation, setRentalLocation] = useState<string>('');

  // 일정별 대표 이미지 캐시 (Wikipedia API 조회 결과 저장)
  const [wikiImageCache, setWikiImageCache] = useState<Record<string, string>>({});
  const requestedWikiQueriesRef = useRef<Set<string>>(new Set());

  // 호버된 일정의 대표 이미지를 Wikipedia API에서 비동기로 조회하여 캐싱
  useEffect(() => {
    if (!hoveredActivityId) return;
    const act = activities.find(a => a.id === hoveredActivityId);
    if (!act || act.isTransport || act.imageUrl) return;

    const rawKeyword = (act.location || act.title || '')
      .replace(/\(더블클릭.*?\)/g, '')
      .replace(/\[.*?\]/g, '')
      .replace(/\d+차\s*숙소/g, '')
      .trim();
    if (!rawKeyword || wikiImageCache[rawKeyword] || requestedWikiQueriesRef.current.has(rawKeyword)) {
      return;
    }

    requestedWikiQueriesRef.current.add(rawKeyword);
    let cancelled = false;

    const fetchWikiThumbnail = async () => {
      const candidates = buildSearchCandidates(rawKeyword);
      const langs = ['ko', 'ja', 'en'];

      for (const cand of candidates) {
        const query = encodeURIComponent(cand);
        for (const lang of langs) {
          if (cancelled) return;
          try {
            const url = `https://${lang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${query}&gsrlimit=5&prop=pageimages&piprop=thumbnail&pithumbsize=480&format=json&origin=*`;
            const res = await fetch(url);
            if (!res.ok) continue;
            const data = await res.json();
            const pages = data?.query?.pages
              ? (Object.values(data.query.pages) as Array<{ index?: number; thumbnail?: { source?: string } }>)
              : [];
            pages.sort((a, b) => (a.index || 99) - (b.index || 99));
            const thumb = pages.find(
              p => p.thumbnail?.source && !isUnwantedThumbUrl(p.thumbnail.source)
            )?.thumbnail?.source;
            if (!cancelled && thumb) {
              setWikiImageCache(prev => ({ ...prev, [rawKeyword]: thumb }));
              return;
            }
          } catch {
            // try next language
          }
        }
      }

      if (cancelled) return;
      for (const cand of candidates) {
        const query = encodeURIComponent(cand);
        try {
          const commonsUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${query}&gsrnamespace=6&gsrlimit=5&prop=imageinfo&iiprop=url&iiurlwidth=480&format=json&origin=*`;
          const cRes = await fetch(commonsUrl);
          if (cRes.ok) {
            const cData = await cRes.json();
            const cPages = cData?.query?.pages
              ? (Object.values(cData.query.pages) as Array<{
                  index?: number;
                  imageinfo?: Array<{ thumburl?: string; url?: string }>;
                }>)
              : [];
            cPages.sort((a, b) => (a.index || 99) - (b.index || 99));
            const foundUrl = cPages
              .map(p => p.imageinfo?.[0]?.thumburl || p.imageinfo?.[0]?.url)
              .find((u): u is string => Boolean(u) && !isUnwantedThumbUrl(u!));
            if (!cancelled && foundUrl) {
              setWikiImageCache(prev => ({ ...prev, [rawKeyword]: foundUrl }));
              return;
            }
          }
        } catch {
          // ignore
        }
      }
    };

    fetchWikiThumbnail();
    return () => {
      cancelled = true;
    };
  }, [hoveredActivityId, activities, wikiImageCache]);

  // 더블클릭 편집 모달 상태
  const [editingActivity, setEditingActivity] = useState<TravelActivity | null>(null);

  // 빈 칸 드래그 생성 상태
  const [creatingState, setCreatingState] = useState<{
    startDayNum: number;
    startSlot: number;
    currentDayNum: number;
    currentSlot: number;
  } | null>(null);

  // 상단 바 오른쪽 교통 아이콘 드래그 상태
  const [paletteDragState, setPaletteDragState] = useState<{
    transportType: TransportType;
    clientX: number;
    clientY: number;
    targetDayNum: number | null;
    targetSlot: number | null;
  } | null>(null);

  // 드래그 이동 및 Ctrl+드래그 복사 상태
  const [movingState, setMovingState] = useState<{
    sourceId: string;
    activeId: string;
    isCopy: boolean;
    initialAbsStart: number;
    grabOffsetHours: number;
    hasMoved: boolean;
  } | null>(null);

  // 드래그 리사이즈 상태
  const [resizingState, setResizingState] = useState<{
    id: string;
    edge: 'left' | 'right';
    initialAbsStart: number;
    initialAbsEnd: number;
  } | null>(null);

  const rowRefs = useRef<{ [date: string]: HTMLDivElement | null }>({});

  const formatNowTime = () => {
    const now = new Date();
    return `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now
      .getSeconds()
      .toString()
      .padStart(2, '0')}`;
  };

  // 바깥 클릭 시 여행 목록 드롭다운 닫기
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (tripSwitcherRef.current && !tripSwitcherRef.current.contains(e.target as Node)) {
        setIsTripSwitcherOpen(false);
      }
    };
    if (isTripSwitcherOpen) {
      window.addEventListener('mousedown', handleClickOutside);
    }
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, [isTripSwitcherOpen]);

  // Firebase Firestore에 전체 여행 목록 데이터 저장하는 함수
  const pushToServer = useCallback(async (nextTrips: TripPlan[], nextActiveId: string) => {
    const current = nextTrips.find(t => t.id === nextActiveId) || nextTrips[0];
    try {
      setSyncStatus('saving');
      const updatedAt = await saveTripToCloud({
        activeTripId: nextActiveId,
        trips: nextTrips,
        // 하위 호환용 현재 활성 여행 필드 동시 기록
        startDate: current?.startDate,
        endDate: current?.endDate,
        regionHint: current?.regionHint,
        displayStartHour: current?.displayStartHour,
        displayEndHour: current?.displayEndHour,
        colorOrder: current?.colorOrder,
        colorLabels: current?.colorLabels,
        activities: current?.activities || [],
      });
      lastServerUpdatedAtRef.current = updatedAt;
      setSyncStatus('synced');
      setLastSyncedTime(formatNowTime());
    } catch {
      setSyncStatus('offline');
    }
  }, []);

  // 클라우드 응답에서 다중 여행 목록 복원 헬퍼 (구버전 단일 여행 데이터도 자동 변환)
  const parseServerTrips = useCallback(
    (serverData: SyncedTripData | CloudTripPayload): { trips: TripPlan[]; activeTripId: string } | null => {
      if (!serverData || serverData.exists === false) return null;

      if (Array.isArray(serverData.trips) && serverData.trips.length > 0) {
        const normalized = (serverData.trips as Partial<TripPlan>[]).map(t => createDefaultTrip(t));
        const activeId =
          normalized.find(t => t.id === serverData.activeTripId)?.id || normalized[0].id;
        return { trips: normalized, activeTripId: activeId };
      }

      // 기존 단일 여행만 저장되어 있던 경우 첫 번째 여행으로 마이그레이션
      const migrated = createDefaultTrip({
        startDate: serverData.startDate || '2027-01-01',
        endDate: serverData.endDate || '2027-01-05',
        regionHint: typeof serverData.regionHint === 'string' ? serverData.regionHint : '일본',
        displayStartHour: typeof serverData.displayStartHour === 'number' ? serverData.displayStartHour : 7,
        displayEndHour: typeof serverData.displayEndHour === 'number' ? serverData.displayEndHour : 24,
        colorOrder: serverData.colorOrder,
        colorLabels: serverData.colorLabels,
        activities: Array.isArray(serverData.activities)
          ? (serverData.activities as TravelActivity[])
          : [],
      });
      return { trips: [migrated], activeTripId: migrated.id };
    },
    []
  );

  // 1. 초기 로드 시 Firestore에서 데이터 불러오기
  useEffect(() => {
    let mounted = true;

    const initLoad = async () => {
      try {
        const cloudData = await loadTripFromCloud();
        if (!mounted) return;

        const parsed = cloudData ? parseServerTrips(cloudData) : null;
        if (parsed && cloudData) {
          skipNextSaveRef.current = true;
          lastServerUpdatedAtRef.current = cloudData.updatedAt || Date.now();
          setTrips(parsed.trips);
          setActiveTripId(parsed.activeTripId);
          setSyncStatus('synced');
          setLastSyncedTime(formatNowTime());
        } else {
          const local = initialData.current;
          if (local.trips.some(t => t.activities.length > 0)) {
            await pushToServer(local.trips, local.activeTripId);
          } else {
            setSyncStatus('synced');
          }
        }
      } catch {
        if (mounted) setSyncStatus('offline');
      } finally {
        if (mounted) isInitialLoadedRef.current = true;
      }
    };

    initLoad();
    return () => {
      mounted = false;
    };
  }, [parseServerTrips, pushToServer]);

  // 2. 로컬 상태 변경 시 localStorage 백업 + Firestore 자동 저장
  useEffect(() => {
    localStorage.setItem('travel-planner-trips-v1', JSON.stringify(trips));
    localStorage.setItem('travel-planner-active-trip-id', activeTripId);

    // 구버전 키에도 현재 활성 여행 백업 유지
    const curr = trips.find(t => t.id === activeTripId) || trips[0];
    if (curr) {
      localStorage.setItem('trip-start-date', curr.startDate);
      localStorage.setItem('trip-end-date', curr.endDate);
      localStorage.setItem('trip-region-hint', curr.regionHint);
      localStorage.setItem('trip-display-start-hour', String(curr.displayStartHour));
      localStorage.setItem('trip-display-end-hour', String(curr.displayEndHour));
      localStorage.setItem('trip-color-order', JSON.stringify(curr.colorOrder));
      localStorage.setItem('trip-color-labels', JSON.stringify(curr.colorLabels));
      localStorage.setItem('japan-trip-activities-v2', JSON.stringify(curr.activities));
    }

    if (!isInitialLoadedRef.current) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }

    if (creatingState || movingState || resizingState || paletteDragState || draggingLegendColor) return;

    const timer = setTimeout(() => {
      pushToServer(trips, activeTripId);
    }, 250);

    return () => clearTimeout(timer);
  }, [
    trips,
    activeTripId,
    creatingState,
    movingState,
    resizingState,
    paletteDragState,
    draggingLegendColor,
    pushToServer,
  ]);

  // 3. 다른 기기(PC <-> 휴대폰)에서 수정된 내용 Firestore 실시간 리스너로 반영
  useEffect(() => {
    const unsubscribe = subscribeTripCloud(cloudData => {
      if (
        creatingState ||
        movingState ||
        resizingState ||
        paletteDragState ||
        editingActivity ||
        editingLegendColor ||
        draggingLegendColor ||
        isNewTripModalOpen
      ) {
        return;
      }

      if (cloudData.updatedAt && cloudData.updatedAt > lastServerUpdatedAtRef.current) {
        const parsed = parseServerTrips(cloudData);
        if (parsed) {
          skipNextSaveRef.current = true;
          lastServerUpdatedAtRef.current = cloudData.updatedAt;
          setTrips(parsed.trips);
          setActiveTripId(prevId =>
            parsed.trips.some(t => t.id === prevId) ? prevId : parsed.activeTripId
          );
          setSyncStatus('synced');
          setLastSyncedTime(formatNowTime());
        }
      }
    });

    return () => unsubscribe();
  }, [
    creatingState,
    movingState,
    resizingState,
    paletteDragState,
    editingActivity,
    editingLegendColor,
    draggingLegendColor,
    isNewTripModalOpen,
    parseServerTrips,
  ]);

  // Ctrl+Z(취소), Ctrl+Y(다시하기), Delete/Backspace(선택 일정 삭제) 단축키 처리
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (editingActivity || editingLegendColor || isNewTripModalOpen) return;
      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;

      const isMod = e.ctrlKey || e.metaKey;
      if (isMod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
        return;
      }
      if ((isMod && e.key.toLowerCase() === 'y') || (isMod && e.shiftKey && e.key.toLowerCase() === 'z')) {
        e.preventDefault();
        handleRedo();
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedActivityId) {
        e.preventDefault();
        setActivities(prev => prev.filter(act => act.id !== selectedActivityId));
        setSelectedActivityId(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedActivityId, editingActivity, editingLegendColor, isNewTripModalOpen, handleUndo, handleRedo]);

  // 자동 입력된 이동수단 일괄 삭제
  const handleDeleteAutoTransports = () => {
    setAutoPlanNotice(null);
    const isAutoGeneratedTransport = (act: TravelActivity) =>
      Boolean(act.isTransport) &&
      typeof act.location === 'string' &&
      /^\d+분$/.test(act.location.trim());

    const autoCount = activeTrip.activities.filter(isAutoGeneratedTransport).length;
    if (autoCount === 0) {
      setAutoPlanNotice('삭제할 자동 입력 이동수단이 없습니다.');
      return;
    }

    setActivities(prev => prev.filter(act => !isAutoGeneratedTransport(act)));
    setSelectedActivityId(null);
    setAutoPlanNotice(`자동 입력된 이동수단 ${autoCount}개를 삭제했습니다. (Ctrl+Z로 복구 가능)`);
  };

  // 기존 자동 입력 이동수단을 최신 거리/경로 기준으로 다시 계산해 갱신
  const handleRefreshAutoTransports = () => {
    setAutoPlanNotice(null);
    const isAutoGeneratedTransport = (act: TravelActivity) =>
      Boolean(act.isTransport) &&
      typeof act.location === 'string' &&
      /^\d+분$/.test(act.location.trim());

    const cleanedActivities = activeTrip.activities.filter(act => !isAutoGeneratedTransport(act));
    const cleanedTrip: TripPlan = { ...activeTrip, activities: cleanedActivities };
    const { activities: refreshed, addedCount } = autoFillMissingTransports(cleanedTrip);

    setActivities(refreshed);
    setSelectedActivityId(null);
    setAutoPlanNotice(`이동수단 ${addedCount}개를 최신 거리·환승 기준으로 갱신했습니다. (Ctrl+Z로 취소 가능)`);
  };

  // 렌터카 대여 모달 열기
  const handleOpenRentalModal = () => {
    setRentalPickupDate(startDate);
    setRentalPickupHour(9);
    setRentalReturnDate(endDate);
    setRentalReturnHour(18);
    setRentalTitle('렌터카 대여');
    setRentalLocation('');
    setIsRentalModalOpen(true);
  };

  // 렌터카 대여 일정 생성 + 대여 기간 내 기존 자동 이동수단을 자동차(`car`)로 즉시 전환
  const handleCreateRentalCar = () => {
    if (!rentalPickupDate || !rentalReturnDate) return;
    const startAbs = dateToDayNum(rentalPickupDate) * 24 + rentalPickupHour;
    const endAbs = dateToDayNum(rentalReturnDate) * 24 + rentalReturnHour;
    const duration = endAbs - startAbs;

    if (duration < 0.5) {
      alert('반납 일시는 인수 일시보다 최소 30분 이상 뒤여야 합니다.');
      return;
    }

    const newRental: TravelActivity = {
      id: Math.random().toString(36).substring(2, 9),
      date: rentalPickupDate,
      title: rentalTitle.trim() || '렌터카 대여',
      location: rentalLocation.trim(),
      startTime: rentalPickupHour,
      duration,
      color: '#e67700',
      isTransport: false,
      isRentalCar: true,
    };

    const carMeta = getTransportMeta('car');
    const updatedList = [...activeTrip.activities, newRental].map(act => {
      if (!act.isTransport) return act;
      const tStart = dateToDayNum(act.date) * 24 + act.startTime;
      const tEnd = tStart + act.duration;
      const tMid = (tStart + tEnd) / 2;
      if (tMid >= startAbs - 0.01 && tMid <= endAbs + 0.01) {
        return {
          ...act,
          title: `${carMeta.label} 이동`,
          color: carMeta.color,
          transportType: 'car' as TransportType,
        };
      }
      return act;
    });

    setActivities(updatedList);
    setSelectedActivityId(newRental.id);
    setIsRentalModalOpen(false);
    setAutoPlanNotice('렌터카 대여 일정이 추가되었으며, 해당 기간의 이동수단이 자동차(🚗)로 전환되었습니다.');
  };

  // 입력 안 된 이동수단(도보/대중교통) 및 이동시간(분) 일괄 자동 생성
  const handleAutoFillTransports = () => {
    setAutoPlanNotice(null);
    const { activities: filled, addedCount } = autoFillMissingTransports(activeTrip);
    if (addedCount === 0) {
      setAutoPlanNotice('자동으로 추가할 빈 이동수단 구간이 없습니다. 두 일정 사이에 30분 이상 간격이 있고 이동수단이 비어 있는 구간을 확인해 주세요.');
      return;
    }
    setActivities(filled);
    setAutoPlanNotice(`비어 있던 이동수단 ${addedCount}개(도보/대중교통 및 분 단위 이동시간)를 자동으로 입력했습니다. (Ctrl+Z로 취소 가능)`);
  };

  // 추천 일정 자동 생성 실행 (차트에 즉시 미리보기로 넣고 적용 여부 질문 배너 표시)
  const handleGenerateAutoItinerary = () => {
    setAutoPlanNotice(null);
    const baseActivities = autoPlanBackupActivities ?? activeTrip.activities;
    const baseTrip: TripPlan = { ...activeTrip, activities: baseActivities };
    const generated = generateRecommendedItinerary(baseTrip);

    const baseIds = new Set(baseActivities.map(a => a.id));
    const newlyAdded = generated.filter(a => !baseIds.has(a.id));

    if (newlyAdded.length === 0) {
      setAutoPlanNotice('빈 시간대가 부족해 추가할 추천 일정을 찾지 못했습니다. 상단 표시 시간 범위나 여행 날짜를 넓힌 뒤 다시 눌러주세요.');
      return;
    }

    const { mealColor } = resolveCategoryColors(activeTrip.colorOrder, activeTrip.colorLabels);
    const addedTransports = newlyAdded.filter(a => a.isTransport).length;
    const addedMeals = newlyAdded.filter(a => !a.isTransport && a.color === mealColor).length;
    const addedSights = newlyAdded.filter(a => !a.isTransport && a.color !== mealColor).length;

    setAutoPlanBackupActivities(baseActivities);
    setAutoPlanSummary({ addedMeals, addedSights, addedTransports });
    setActivities(generated);
    setSelectedActivityId(newlyAdded.find(a => !a.isTransport)?.id || newlyAdded[0].id);
  };

  // 추천 일정 적용 확정
  const handleConfirmAutoItinerary = () => {
    setAutoPlanBackupActivities(null);
    setAutoPlanSummary(null);
  };

  // 추천 일정 취소 (원래 일정으로 복원)
  const handleCancelAutoItinerary = () => {
    if (autoPlanBackupActivities) {
      setActivities(autoPlanBackupActivities);
    }
    setAutoPlanBackupActivities(null);
    setAutoPlanSummary(null);
    setSelectedActivityId(null);
  };

  // 여행 전환 핸들러
  const handleSelectTrip = (tripId: string) => {
    setAutoPlanBackupActivities(null);
    setAutoPlanSummary(null);
    setActiveTripId(tripId);
    setSelectedActivityId(null);
    setHoveredActivityId(null);
    setHoverTooltipPos(null);
    setEditingActivity(null);
    setIsTripSwitcherOpen(false);
  };

  // 새 여행 만들기 모달 열기
  const handleOpenNewTripModal = () => {
    setIsTripSwitcherOpen(false);
    // 마지막 여행의 종료일 다음날을 기본 시작일로 제안
    const lastTrip = trips[trips.length - 1];
    if (lastTrip && lastTrip.endDate) {
      const nextStartNum = dateToDayNum(lastTrip.endDate) + 14;
      setNewTripStartDate(dayNumToDate(nextStartNum));
      setNewTripEndDate(dayNumToDate(nextStartNum + 3));
    }
    setNewTripRegion('');
    setIsNewTripModalOpen(true);
  };

  // 새 여행 생성 확정
  const handleCreateNewTrip = () => {
    if (!newTripStartDate || !newTripEndDate || dateToDayNum(newTripStartDate) > dateToDayNum(newTripEndDate)) {
      alert('종료 날짜는 시작 날짜보다 같거나 뒤여야 합니다.');
      return;
    }

    const created = createDefaultTrip({
      startDate: newTripStartDate,
      endDate: newTripEndDate,
      regionHint: newTripRegion.trim() || '일본',
      colorOrder: [...activeTrip.colorOrder],
      colorLabels: { ...activeTrip.colorLabels },
      activities: [],
    });

    setTrips(prev => [...prev, created]);
    setActiveTripId(created.id);
    setSelectedActivityId(null);
    setHoveredActivityId(null);
    setHoverTooltipPos(null);
    setIsNewTripModalOpen(false);
  };

  // 여행 삭제 (최소 1개는 유지)
  const handleDeleteTrip = (e: React.MouseEvent, tripId: string) => {
    e.stopPropagation();
    if (trips.length <= 1) {
      alert('최소 1개의 여행 일정표는 남아 있어야 합니다.');
      return;
    }
    const target = trips.find(t => t.id === tripId);
    if (!window.confirm(`"${target?.startDate} ~ ${target?.endDate} (${target?.regionHint || '여행'})" 일정을 삭제할까요?`)) {
      return;
    }
    const remaining = trips.filter(t => t.id !== tripId);
    setTrips(remaining);
    if (activeTripId === tripId) {
      setActiveTripId(remaining[0].id);
      setSelectedActivityId(null);
    }
  };

  // 표시 시작/종료 시간 변경 핸들러
  const handleChangeDisplayStartHour = (nextStart: number) => {
    setDisplayStartHour(nextStart);
    if (nextStart >= displayEndHour) {
      setDisplayEndHour(Math.min(24, nextStart + 1));
    }
  };

  const handleChangeDisplayEndHour = (nextEnd: number) => {
    setDisplayEndHour(nextEnd);
    if (nextEnd <= displayStartHour) {
      setDisplayStartHour(Math.max(0, nextEnd - 1));
    }
  };

  // 범례 칩 더블클릭 시작
  const handleStartEditLegend = (color: string) => {
    setEditingLegendColor(color);
    setEditingLegendText(colorLabels[color] || '');
  };

  // 범례 칩 이름 저장
  const handleSaveLegendLabel = () => {
    if (!editingLegendColor) return;
    setColorLabels(prev => ({
      ...prev,
      [editingLegendColor]: editingLegendText.trim(),
    }));
    setEditingLegendColor(null);
    setEditingLegendText('');
  };

  // 선택된 일정이 있을 때 색깔 칩을 클릭하면 즉시 일정의 색깔 변경
  const handleQuickApplyLegendColor = (color: string) => {
    if (!selectedActivityId) return;
    setActivities(prev =>
      prev.map(act => (act.id === selectedActivityId ? { ...act, color } : act))
    );
  };

  // 색깔 구분 칩 드래그 앤 드롭 순서 변경 핸들러
  const handleLegendDragStart = (e: React.DragEvent<HTMLDivElement>, color: string) => {
    if (editingLegendColor) {
      e.preventDefault();
      return;
    }
    setDraggingLegendColor(color);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', color);
  };

  const handleLegendDragOver = (e: React.DragEvent<HTMLDivElement>, targetColor: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (draggingLegendColor && draggingLegendColor !== targetColor) {
      setDragOverLegendColor(targetColor);
    }
  };

  const handleLegendDrop = (e: React.DragEvent<HTMLDivElement>, targetColor: string) => {
    e.preventDefault();
    const sourceColor = draggingLegendColor || e.dataTransfer.getData('text/plain');
    if (sourceColor && sourceColor !== targetColor) {
      setColorOrder(prev => {
        const next = [...prev];
        const fromIdx = next.indexOf(sourceColor);
        const toIdx = next.indexOf(targetColor);
        if (fromIdx === -1 || toIdx === -1) return prev;
        next.splice(fromIdx, 1);
        next.splice(toIdx, 0, sourceColor);
        return next;
      });
    }
    setDraggingLegendColor(null);
    setDragOverLegendColor(null);
  };

  const handleLegendDragEnd = () => {
    setDraggingLegendColor(null);
    setDragOverLegendColor(null);
  };

  const dateList = getDateRange(startDate, endDate);

  // 기준 공항 자동 감지 (일출/일몰 및 날씨 기준 좌표용)
  const referenceAirport = detectReferenceAirport(activities, regionHint);

  // 오늘 환율 및 3개월치(90일) 환율 추이 상태
  const [selectedCurrency, setSelectedCurrency] = useState<CurrencyCode>(() =>
    detectDefaultCurrency(activeTrip.regionHint, referenceAirport.name)
  );
  const [fxSeries, setFxSeries] = useState<FxPoint[]>([]);
  const [fxLoading, setFxLoading] = useState<boolean>(false);

  // 여행 지역이 바뀌면 기본 통화 자동 동기화
  useEffect(() => {
    setSelectedCurrency(detectDefaultCurrency(regionHint, referenceAirport.name));
  }, [activeTrip.id, regionHint, referenceAirport.name]);

  // Frankfurter API에서 최근 3개월(90일) + 오늘 환율 조회
  useEffect(() => {
    let cancelled = false;
    const meta = SUPPORTED_CURRENCIES.find(c => c.code === selectedCurrency) || SUPPORTED_CURRENCIES[0];

    const fetchFxHistory = async () => {
      setFxLoading(true);

      try {
        const endDt = new Date();
        const startDt = new Date(endDt.getTime() - 92 * 86400000);
        const startStr = startDt.toISOString().slice(0, 10);
        const endStr = endDt.toISOString().slice(0, 10);

        // Frankfurter API는 주요 통화(JPY, USD, EUR, THB, SGD, HKD, CNY) 직접 지원, TWD는 USD 경유 환산
        if (meta.code !== 'TWD') {
          const url = `https://api.frankfurter.app/${startStr}..${endStr}?from=${meta.code}&to=KRW`;
          const res = await fetch(url);
          if (!res.ok) throw new Error('FX fetch failed');
          const data = await res.json();
          const ratesObj = data?.rates || {};
          const points: FxPoint[] = Object.keys(ratesObj)
            .sort()
            .map(d => ({
              date: d,
              krwValue: Number((ratesObj[d].KRW * meta.unit).toFixed(2)),
            }))
            .filter(p => !isNaN(p.krwValue) && p.krwValue > 0);

          if (!cancelled) {
            if (points.length > 0) {
              setFxSeries(points);
            } else {
            }
          }
        } else {
          // TWD(대만달러): USD->KRW 시계열 + 무료 TWD 비율 반영
          const [krwRes, twdRes] = await Promise.all([
            fetch(`https://api.frankfurter.app/${startStr}..${endStr}?from=USD&to=KRW`),
            fetch('https://open.er-api.com/v6/latest/USD'),
          ]);
          if (!krwRes.ok || !twdRes.ok) throw new Error('TWD fetch failed');
          const krwData = await krwRes.json();
          const twdData = await twdRes.json();
          const usdToTwd = twdData?.rates?.TWD || 32.5;
          const ratesObj = krwData?.rates || {};
          const points: FxPoint[] = Object.keys(ratesObj)
            .sort()
            .map(d => ({
              date: d,
              krwValue: Number(((ratesObj[d].KRW / usdToTwd) * meta.unit).toFixed(2)),
            }))
            .filter(p => !isNaN(p.krwValue) && p.krwValue > 0);

          if (!cancelled) {
            if (points.length > 0) {
              setFxSeries(points);
            } else {
            }
          }
        }
      } catch {
      } finally {
        if (!cancelled) setFxLoading(false);
      }
    };

    fetchFxHistory();
    return () => {
      cancelled = true;
    };
  }, [selectedCurrency]);


  // 날짜별 날씨/기온 상태 (예보 있으면 예보, 먼 미래라 예보 없으면 작년 동일 날짜 기온/날씨 조회)
  const [weatherByDate, setWeatherByDate] = useState<Record<string, DailyWeatherInfo>>({});

  useEffect(() => {
    if (dateList.length === 0) return;
    let cancelled = false;

    const fetchWeatherForTrip = async () => {
      const lat = referenceAirport.lat;
      const lon = referenceAirport.lon;
      const start = dateList[0];
      const end = dateList[dateList.length - 1];

      const nextMap: Record<string, DailyWeatherInfo> = {};

      // 1단계: Open-Meteo 단기/중기 예보 API 조회 (오늘 기준 약 16일 이내 날짜)
      try {
        const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&start_date=${start}&end_date=${end}`;
        const res = await fetch(forecastUrl);
        if (res.ok) {
          const data = await res.json();
          if (data?.daily?.time && Array.isArray(data.daily.time)) {
            data.daily.time.forEach((d: string, idx: number) => {
              const maxT = data.daily.temperature_2m_max?.[idx];
              const minT = data.daily.temperature_2m_min?.[idx];
              const code = data.daily.weather_code?.[idx];
              if (typeof maxT === 'number' && typeof minT === 'number' && typeof code === 'number') {
                const { icon, label } = weatherCodeToIconAndLabel(code);
                nextMap[d] = {
                  date: d,
                  icon,
                  label,
                  minTemp: Math.round(minT),
                  maxTemp: Math.round(maxT),
                  isForecast: true,
                };
              }
            });
          }
        }
      } catch {
        // 예보 범위 밖이거나 네트워크 일시 오류 시 작년 기록 조회로 진행
      }

      // 2단계: 예보가 없는 미래 일정 날짜들은 작년 동일 날짜의 실제 관측 기록(Archive API) 조회
      const missingDates = dateList.filter(d => !nextMap[d]);
      if (missingDates.length > 0) {
        const lastYearStart = shiftDateYear(missingDates[0], -1);
        const lastYearEnd = shiftDateYear(missingDates[missingDates.length - 1], -1);
        const lastYearNum = parseInt(lastYearStart.slice(0, 4), 10);

        try {
          const archiveUrl = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&start_date=${lastYearStart}&end_date=${lastYearEnd}`;
          const archRes = await fetch(archiveUrl);
          if (archRes.ok) {
            const archData = await archRes.json();
            if (archData?.daily?.time && Array.isArray(archData.daily.time)) {
              const archLookup: Record<string, { code: number; maxT: number; minT: number }> = {};
              archData.daily.time.forEach((d: string, idx: number) => {
                const maxT = archData.daily.temperature_2m_max?.[idx];
                const minT = archData.daily.temperature_2m_min?.[idx];
                const code = archData.daily.weather_code?.[idx];
                if (typeof maxT === 'number' && typeof minT === 'number' && typeof code === 'number') {
                  archLookup[d] = { code, maxT, minT };
                }
              });

              for (const origDate of missingDates) {
                const lyDate = shiftDateYear(origDate, -1);
                const found = archLookup[lyDate];
                if (found) {
                  const { icon, label } = weatherCodeToIconAndLabel(found.code);
                  nextMap[origDate] = {
                    date: origDate,
                    icon,
                    label,
                    minTemp: Math.round(found.minT),
                    maxTemp: Math.round(found.maxT),
                    isForecast: false,
                    sourceYear: lastYearNum,
                  };
                }
              }
            }
          }
        } catch {
          // ignore
        }
      }

      if (!cancelled && Object.keys(nextMap).length > 0) {
        setWeatherByDate(nextMap);
      }
    };

    fetchWeatherForTrip();
    return () => {
      cancelled = true;
    };
  }, [startDate, endDate, referenceAirport.lat, referenceAirport.lon]);

  const getPointerDayAndSlot = (
    clientX: number,
    clientY: number,
    strictBounds = false
  ): { dayNum: number; slot: number } | null => {
    if (dateList.length === 0) return null;

    let matchedDate: string | null = null;
    let minVerticalDist = Infinity;

    for (const d of dateList) {
      const el = rowRefs.current[d];
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (clientY >= rect.top && clientY <= rect.bottom) {
        matchedDate = d;
        minVerticalDist = 0;
        break;
      }
      if (!strictBounds) {
        const dist = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
        if (dist < minVerticalDist) {
          minVerticalDist = dist;
          matchedDate = d;
        }
      }
    }

    if (!matchedDate) return null;

    const rowEl = rowRefs.current[matchedDate];
    if (!rowEl) return null;

    const rect = rowEl.getBoundingClientRect();
    if (strictBounds && (clientX < rect.left || clientX > rect.right)) {
      return null;
    }

    const relX = Math.max(0, Math.min(clientX - rect.left, rect.width - 1));
    const slot = Math.floor((relX / rect.width) * visibleSlotsCount);

    return { dayNum: dateToDayNum(matchedDate), slot };
  };

  // 해당 날짜·시각(0.5h 슬롯)에 이미 일정(또는 렌터카 기간)이 존재하는지 검사
  const hasExistingActivityAtSlot = (dayNum: number, slot: number): boolean => {
    const slotStartAbs = dayNum * 24 + displayStartHour + slot * 0.5;
    const slotEndAbs = slotStartAbs + 0.5;

    return activities.some(act => {
      const actStartAbs = dateToDayNum(act.date) * 24 + act.startTime;
      const actEndAbs = actStartAbs + act.duration;
      return Math.max(slotStartAbs, actStartAbs) < Math.min(slotEndAbs, actEndAbs);
    });
  };

  const slotToHourOfDay = (slot: number) => displayStartHour + slot * 0.5;

  // 전역 마우스 업 / 무브 이벤트 처리
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (paletteDragState) {
        const hit = getPointerDayAndSlot(e.clientX, e.clientY, true);
        setPaletteDragState(prev =>
          prev
            ? {
                ...prev,
                clientX: e.clientX,
                clientY: e.clientY,
                targetDayNum: hit ? hit.dayNum : null,
                targetSlot: hit ? hit.slot : null,
              }
            : null
        );
        return;
      }

      const pointer = getPointerDayAndSlot(e.clientX, e.clientY, false);
      if (!pointer) return;

      if (creatingState) {
        const startLinear = creatingState.startDayNum * visibleSlotsCount + creatingState.startSlot;
        const rawCurrLinear = pointer.dayNum * visibleSlotsCount + pointer.slot;
        const step = rawCurrLinear >= startLinear ? 1 : -1;

        let safeCurrLinear = startLinear;
        for (let lin = startLinear + step; step > 0 ? lin <= rawCurrLinear : lin >= rawCurrLinear; lin += step) {
          const candDayNum = Math.floor(lin / visibleSlotsCount);
          const candSlot = lin % visibleSlotsCount;
          if (hasExistingActivityAtSlot(candDayNum, candSlot)) {
            break;
          }
          safeCurrLinear = lin;
        }

        const safeDayNum = Math.floor(safeCurrLinear / visibleSlotsCount);
        const safeSlot = safeCurrLinear % visibleSlotsCount;

        setCreatingState(prev =>
          prev ? { ...prev, currentDayNum: safeDayNum, currentSlot: safeSlot } : null
        );
      }

      if (movingState) {
        const pointerAbsHours = pointer.dayNum * 24 + slotToHourOfDay(pointer.slot);
        const nextAbsStart = Math.round((pointerAbsHours - movingState.grabOffsetHours) * 2) / 2;

        const minAllowedDay = dateList.length > 0 ? dateToDayNum(dateList[0]) : 0;
        const maxAllowedDay = dateList.length > 0 ? dateToDayNum(dateList[dateList.length - 1]) : 999999;

        const clampedAbsStart = Math.max(minAllowedDay * 24, Math.min((maxAllowedDay + 1) * 24 - 0.5, nextAbsStart));
        const newDayNum = Math.floor(clampedAbsStart / 24);
        const newStartTime = clampedAbsStart - newDayNum * 24;
        const newDateStr = dayNumToDate(newDayNum);

        const wantCopy = e.ctrlKey || e.metaKey;

        if (wantCopy && !movingState.isCopy) {
          const newCopyId = Math.random().toString(36).substring(2, 9);
          const origDayNum = Math.floor(movingState.initialAbsStart / 24);
          const origStartTime = movingState.initialAbsStart - origDayNum * 24;

          setActivities(prev => {
            const target = prev.find(a => a.id === movingState.activeId);
            if (!target) return prev;
            const restoredOriginal: TravelActivity = {
              ...target,
              date: dayNumToDate(origDayNum),
              startTime: origStartTime,
            };
            const newCopy: TravelActivity = {
              ...target,
              id: newCopyId,
              date: newDateStr,
              startTime: newStartTime,
            };
            return prev.map(a => (a.id === movingState.sourceId ? restoredOriginal : a)).concat(newCopy);
          });

          setSelectedActivityId(newCopyId);
          setMovingState(prev =>
            prev
              ? {
                  ...prev,
                  activeId: newCopyId,
                  isCopy: true,
                  hasMoved: true,
                }
              : null
          );
        } else if (!wantCopy && movingState.isCopy) {
          setActivities(prev =>
            prev
              .filter(a => a.id !== movingState.activeId)
              .map(a =>
                a.id === movingState.sourceId
                  ? { ...a, date: newDateStr, startTime: newStartTime }
                  : a
              )
          );
          setSelectedActivityId(movingState.sourceId);
          setMovingState(prev =>
            prev
              ? {
                  ...prev,
                  activeId: movingState.sourceId,
                  isCopy: false,
                  hasMoved: true,
                }
              : null
          );
        } else {
          setActivities(prev =>
            prev.map(act => {
              if (act.id !== movingState.activeId) return act;
              return {
                ...act,
                date: newDateStr,
                startTime: newStartTime,
              };
            })
          );
          if (Math.abs(clampedAbsStart - movingState.initialAbsStart) >= 0.5) {
            setMovingState(prev => (prev ? { ...prev, hasMoved: true } : null));
          }
        }
      }

      if (resizingState) {
        setActivities(prev =>
          prev.map(act => {
            if (act.id !== resizingState.id) return act;

            if (resizingState.edge === 'right') {
              const targetAbsEnd = pointer.dayNum * 24 + slotToHourOfDay(pointer.slot + 1);
              const nextDuration = Math.max(0.5, targetAbsEnd - resizingState.initialAbsStart);
              return { ...act, duration: nextDuration };
            } else {
              const targetAbsStart = pointer.dayNum * 24 + slotToHourOfDay(pointer.slot);
              const clampedStart = Math.min(resizingState.initialAbsEnd - 0.5, targetAbsStart);
              const newDayNum = Math.floor(clampedStart / 24);
              const newStartTime = clampedStart - newDayNum * 24;
              const nextDuration = resizingState.initialAbsEnd - clampedStart;
              return {
                ...act,
                date: dayNumToDate(newDayNum),
                startTime: newStartTime,
                duration: nextDuration,
              };
            }
          })
        );
      }
    };

    const handleMouseUp = () => {
      if (paletteDragState) {
        if (paletteDragState.targetDayNum !== null && paletteDragState.targetSlot !== null) {
          const meta = getTransportMeta(paletteDragState.transportType);
          const startTime = slotToHourOfDay(paletteDragState.targetSlot);
          const newTransport: TravelActivity = {
            id: Math.random().toString(36).substring(2, 9),
            date: dayNumToDate(paletteDragState.targetDayNum),
            title: `${meta.label} 이동`,
            location: '',
            startTime,
            duration: meta.defaultDuration,
            color: meta.color,
            isTransport: true,
            transportType: meta.type,
          };
          setActivities(prev => [...prev, newTransport]);
          setSelectedActivityId(newTransport.id);
        }
        setPaletteDragState(null);
      }

      if (creatingState) {
        const startLinear = creatingState.startDayNum * visibleSlotsCount + creatingState.startSlot;
        const currLinear = creatingState.currentDayNum * visibleSlotsCount + creatingState.currentSlot;
        const minLinear = Math.min(startLinear, currLinear);
        const maxLinear = Math.max(startLinear, currLinear);

        // 혹시 모를 겹침 방지: 시작 슬롯이 이미 차 있으면 생성 취소
        const checkStartDay = Math.floor(minLinear / visibleSlotsCount);
        const checkStartSlot = minLinear % visibleSlotsCount;
        if (hasExistingActivityAtSlot(checkStartDay, checkStartSlot)) {
          setCreatingState(null);
          isGestureSnapshotTakenRef.current = false;
          return;
        }

        const startDayNum = Math.floor(minLinear / visibleSlotsCount);
        const startSlotInDay = minLinear % visibleSlotsCount;
        const startTime = slotToHourOfDay(startSlotInDay);

        const endDayNum = Math.floor(maxLinear / visibleSlotsCount);
        const endSlotInDay = maxLinear % visibleSlotsCount;
        const endTime = slotToHourOfDay(endSlotInDay + 1);

        const startAbsHours = startDayNum * 24 + startTime;
        const endAbsHours = endDayNum * 24 + endTime;
        const duration = Math.max(0.5, endAbsHours - startAbsHours);

        const isMultiDay = duration > 24 - startTime;
        const firstLegendColor = colorOrder[0] || DEFAULT_COLORS[0];

        const newAct: TravelActivity = {
          id: Math.random().toString(36).substring(2, 9),
          date: dayNumToDate(startDayNum),
          title: isMultiDay ? '숙소 체크인/숙박 (더블클릭 수정)' : '새 일정 (더블클릭해 이름 변경)',
          location: '',
          startTime,
          duration,
          color: firstLegendColor,
          isTransport: false,
        };

        setActivities(prev => [...prev, newAct]);
        setSelectedActivityId(newAct.id);
        setCreatingState(null);
      }

      if (movingState) {
        if (movingState.isCopy && !movingState.hasMoved) {
          setActivities(prev => prev.filter(a => a.id !== movingState.activeId));
          setSelectedActivityId(movingState.sourceId);
        }
        setMovingState(null);
      }

      if (resizingState) setResizingState(null);
      isGestureSnapshotTakenRef.current = false;
    };

    if (creatingState || movingState || resizingState || paletteDragState) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [creatingState, movingState, resizingState, paletteDragState, colorOrder, dateList, displayStartHour, visibleSlotsCount]);

  const handleRowMouseDown = (e: React.MouseEvent<HTMLDivElement>, date: string) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = Math.max(0, Math.min(e.clientX - rect.left, rect.width - 1));
    const slot = Math.floor((relX / rect.width) * visibleSlotsCount);
    const dayNum = dateToDayNum(date);

    // 이미 일정이 차지하고 있는 칸 위에서 클릭/드래그를 시작하면 새 일정을 생성하지 않음
    if (hasExistingActivityAtSlot(dayNum, slot)) {
      return;
    }

    recordUndoSnapshot(trips);
    isGestureSnapshotTakenRef.current = true;

    setCreatingState({
      startDayNum: dayNum,
      startSlot: slot,
      currentDayNum: dayNum,
      currentSlot: slot,
    });
  };

  const handleTransportPaletteMouseDown = (e: React.MouseEvent<HTMLDivElement>, type: TransportType) => {
    e.preventDefault();
    if (e.button !== 0) return;
    recordUndoSnapshot(trips);
    isGestureSnapshotTakenRef.current = true;
    setPaletteDragState({
      transportType: type,
      clientX: e.clientX,
      clientY: e.clientY,
      targetDayNum: null,
      targetSlot: null,
    });
  };

  const handleBarMouseDown = (e: React.MouseEvent<HTMLDivElement>, activity: TravelActivity) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    recordUndoSnapshot(trips);
    isGestureSnapshotTakenRef.current = true;

    const pointer = getPointerDayAndSlot(e.clientX, e.clientY, false);
    if (!pointer) return;

    const initialAbsStart = dateToDayNum(activity.date) * 24 + activity.startTime;
    const pointerAbsHours = pointer.dayNum * 24 + slotToHourOfDay(pointer.slot);
    const isCopyStart = e.ctrlKey || e.metaKey;

    if (isCopyStart) {
      const newCopyId = Math.random().toString(36).substring(2, 9);
      const copiedActivity: TravelActivity = {
        ...activity,
        id: newCopyId,
      };
      setActivities(prev => [...prev, copiedActivity]);
      setSelectedActivityId(newCopyId);
      setMovingState({
        sourceId: activity.id,
        activeId: newCopyId,
        isCopy: true,
        initialAbsStart,
        grabOffsetHours: pointerAbsHours - initialAbsStart,
        hasMoved: false,
      });
    } else {
      setSelectedActivityId(activity.id);
      setMovingState({
        sourceId: activity.id,
        activeId: activity.id,
        isCopy: false,
        initialAbsStart,
        grabOffsetHours: pointerAbsHours - initialAbsStart,
        hasMoved: false,
      });
    }
  };

  const handleResizeMouseDown = (
    e: React.MouseEvent<HTMLDivElement>,
    activity: TravelActivity,
    edge: 'left' | 'right'
  ) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    recordUndoSnapshot(trips);
    isGestureSnapshotTakenRef.current = true;

    const initialAbsStart = dateToDayNum(activity.date) * 24 + activity.startTime;
    const initialAbsEnd = initialAbsStart + activity.duration;

    setSelectedActivityId(activity.id);
    setResizingState({
      id: activity.id,
      edge,
      initialAbsStart,
      initialAbsEnd,
    });
  };

  const handleSaveEdit = () => {
    if (!editingActivity) return;
    const trimmedTitle = editingActivity.title.trim();
    const trimmedLoc = editingActivity.location.trim();
    const resolvedTitle =
      !trimmedTitle || trimmedTitle === '새 일정 (더블클릭해 이름 변경)' || trimmedTitle === '숙소 체크인/숙박 (더블클릭 수정)'
        ? trimmedLoc || '새 일정'
        : trimmedTitle;

    const normalizedActivity: TravelActivity = {
      ...editingActivity,
      title: resolvedTitle,
    };

    setActivities(prev => {
      const nextList = prev.map(act => (act.id === normalizedActivity.id ? normalizedActivity : act));
      if (isRentalCarActivity(normalizedActivity)) {
        const rStart = dateToDayNum(normalizedActivity.date) * 24 + normalizedActivity.startTime;
        const rEnd = rStart + normalizedActivity.duration;
        const carMeta = getTransportMeta('car');
        return nextList.map(act => {
          if (!act.isTransport) return act;
          const tMid = dateToDayNum(act.date) * 24 + act.startTime + act.duration / 2;
          if (tMid >= rStart - 0.01 && tMid <= rEnd + 0.01) {
            return {
              ...act,
              title: `${carMeta.label} 이동`,
              color: carMeta.color,
              transportType: 'car' as TransportType,
            };
          }
          return act;
        });
      }
      return nextList;
    });
    setEditingActivity(null);
  };

  const handleDeleteActivity = (id: string) => {
    setActivities(prev => prev.filter(act => act.id !== id));
    if (selectedActivityId === id) setSelectedActivityId(null);
    setEditingActivity(null);
  };

  // 선택된 일정 분석
  const selectedActivity = activities.find(a => a.id === selectedActivityId) || null;
  const isSelectedTransport = Boolean(selectedActivity?.isTransport);

  let prevPlaceActivity: TravelActivity | null = null;
  let nextPlaceActivity: TravelActivity | null = null;

  if (selectedActivity) {
    const effectiveSelAbsStart =
      selectedSegmentContext &&
      (selectedSegmentContext.role === 'stay_evening' || selectedSegmentContext.role === 'checkout')
        ? dateToDayNum(selectedSegmentContext.date) * 24 + selectedSegmentContext.visStart
        : dateToDayNum(selectedActivity.date) * 24 + selectedActivity.startTime;
    const selAbsStart = effectiveSelAbsStart;
    const selAbsEnd = dateToDayNum(selectedActivity.date) * 24 + selectedActivity.startTime + selectedActivity.duration;

    const nonTransportActivities = activities.filter(a => !a.isTransport && !isRentalCarActivity(a) && a.id !== selectedActivity.id);

    const prevCandidates = nonTransportActivities
      .map(a => {
        const absStart = dateToDayNum(a.date) * 24 + a.startTime;
        const absEnd = absStart + a.duration;
        return { act: a, absStart, absEnd };
      })
      .filter(item => item.absStart < selAbsStart);

    if (prevCandidates.length > 0) {
      prevCandidates.sort((a, b) => {
        const effEndA = Math.min(a.absEnd, selAbsStart);
        const effEndB = Math.min(b.absEnd, selAbsStart);
        if (effEndB !== effEndA) return effEndB - effEndA;
        return b.absStart - a.absStart;
      });
      prevPlaceActivity = prevCandidates[0].act;
    }

    if (isSelectedTransport) {
      const nextCandidates = nonTransportActivities
        .map(a => {
          const absStart = dateToDayNum(a.date) * 24 + a.startTime;
          return { act: a, absStart };
        })
        .filter(item => item.absStart >= selAbsEnd - 0.1);

      if (nextCandidates.length > 0) {
        nextCandidates.sort((a, b) => a.absStart - b.absStart);
        nextPlaceActivity = nextCandidates[0].act;
      }
    }
  }

  const getRawPlaceName = (act: TravelActivity | null) => {
    if (!act || act.isTransport) return '';
    return (
      act.location.trim() ||
      act.title
        .replace('(더블클릭해 이름 변경)', '')
        .replace('(더블클릭 수정)', '')
        .trim()
    );
  };

  const originAct = prevPlaceActivity;
  const destAct = isSelectedTransport ? nextPlaceActivity : selectedActivity;

  const rawOriginPlace = getRawPlaceName(originAct);
  const rawDestPlace = getRawPlaceName(destAct);

  const originQuery = enrichQueryForGoogleMaps(rawOriginPlace, regionHint);
  const destQuery = enrichQueryForGoogleMaps(rawDestPlace, regionHint);

  const isSelectedInRentalCar = Boolean(
    selectedActivity &&
      isWindowCoveredByRentalCar(
        activities,
        dateToDayNum(selectedActivity.date) * 24 + selectedActivity.startTime,
        dateToDayNum(selectedActivity.date) * 24 + selectedActivity.startTime + selectedActivity.duration
      )
  );

  const effectiveTransitMode: TransitMode =
    (isSelectedTransport && selectedActivity?.transportType === 'car') || isSelectedInRentalCar
      ? 'd'
      : isSelectedTransport && selectedActivity?.transportType === 'walk'
      ? 'w'
      : transitMode;

  const buildEmbedMapUrl = () => {
    if (originQuery && destQuery) {
      return `https://maps.google.com/maps?saddr=${encodeURIComponent(
        originQuery
      )}&daddr=${encodeURIComponent(destQuery)}&dirflg=${effectiveTransitMode}&ie=UTF8&output=embed`;
    }
    const fallbackSingle = destQuery || originQuery || regionHint || 'Tokyo';
    return `https://maps.google.com/maps?q=${encodeURIComponent(
      fallbackSingle
    )}&t=&z=16&ie=UTF8&iwloc=&output=embed`;
  };

  const buildExternalDirectionsUrl = () => {
    const modeMap: Record<TransitMode, string> = {
      r: 'transit',
      w: 'walking',
      d: 'driving',
    };
    if (originQuery && destQuery) {
      return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(
        originQuery
      )}&destination=${encodeURIComponent(destQuery)}&travelmode=${modeMap[effectiveTransitMode]}`;
    }
    const single = destQuery || originQuery;
    if (single) {
      return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(single)}`;
    }
    return 'https://www.google.com/maps';
  };

  const draggingTransportMeta = paletteDragState ? getTransportMeta(paletteDragState.transportType) : null;

  const firstDateSun =
    dateList.length > 0
      ? calculateSunTimes1Min(dateList[0], referenceAirport.lat, referenceAirport.lon, referenceAirport.tzOffset)
      : null;

  return (
    <div className="app-container">
      {/* 상단 오른쪽에서 교통 아이콘 드래그 중일 때 커서를 따라다니는 아이콘 배지 */}
      {paletteDragState && draggingTransportMeta && (
        <div
          className="transport-drag-ghost"
          style={{
            left: paletteDragState.clientX + 12,
            top: paletteDragState.clientY + 12,
            borderColor: draggingTransportMeta.color,
          }}
        >
          <span>{draggingTransportMeta.icon}</span>
        </div>
      )}

      {/* 마우스 호버 시 어떤 일정이나 헤더에도 가려지지 않고 항상 최상단에 표시되는 플로팅 툴팁 */}
      {(() => {
        if (!hoveredActivityId || !hoverTooltipPos || movingState || resizingState || paletteDragState) {
          return null;
        }
        const hoveredAct = activities.find(a => a.id === hoveredActivityId);
        if (!hoveredAct) return null;

        const isTransport = Boolean(hoveredAct.isTransport);
        const transportMeta = isTransport ? getTransportMeta(hoveredAct.transportType) : null;
        const categoryName = !isTransport ? colorLabels[hoveredAct.color] || '' : '';

        const isRental = isRentalCarActivity(hoveredAct);
        const effectiveCatLabel = isRental ? '렌터카' : categoryName;
        const rawLookupKey = (hoveredAct.location || hoveredAct.title || '')
          .replace(/\(더블클릭.*?\)/g, '')
          .replace(/\[.*?\]/g, '')
          .replace(/\d+차\s*숙소/g, '')
          .trim();
        const previewImgSrc =
          (hoveredAct.imageUrl && hoveredAct.imageUrl.trim()) ||
          (rawLookupKey && wikiImageCache[rawLookupKey]) ||
          getCuratedPhotoUrl(hoveredAct, effectiveCatLabel);
        const fallbackSvg = buildFallbackSvgDataUri(
          getEffectiveActivityTitle(hoveredAct),
          effectiveCatLabel,
          hoveredAct.color
        );

        const clampedX = Math.max(185, Math.min(window.innerWidth - 185, hoverTooltipPos.x));
        const showBelow = hoverTooltipPos.y < 230;

        return (
          <div
            className={`location-hover-tooltip-global ${showBelow ? 'below' : 'above'} ${
              !isTransport ? 'has-preview-image' : ''
            }`}
            style={{
              left: clampedX,
              top: showBelow ? hoverTooltipPos.y + 52 : hoverTooltipPos.y - 10,
            }}
          >
            {isTransport ? (
              <>
                <div className="tooltip-location">
                  {transportMeta?.icon} {transportMeta?.label} 이동 (경로 계산 제외)
                </div>
                <div className="tooltip-sub">
                  {formatActivityRange(hoveredAct)} · 클릭 시 앞→뒤 장소 동선 표시
                </div>
              </>
            ) : (
              <>
                <div className="tooltip-preview-img-wrap">
                  <img
                    src={previewImgSrc}
                    alt={getEffectiveActivityTitle(hoveredAct)}
                    className="tooltip-preview-img"
                    onError={e => {
                      const imgEl = e.currentTarget;
                      if (imgEl.src !== fallbackSvg) {
                        imgEl.src = fallbackSvg;
                      }
                    }}
                  />
                  {effectiveCatLabel && (
                    <span
                      className="tooltip-img-badge"
                      style={{ backgroundColor: hoveredAct.color }}
                    >
                      {effectiveCatLabel}
                    </span>
                  )}
                </div>
                <div className="tooltip-body-pad">
                  <div className="tooltip-location">
                    📍 {hoveredAct.location.trim() ? hoveredAct.location : getEffectiveActivityTitle(hoveredAct)}
                  </div>
                  <div className="tooltip-sub">
                    {getEffectiveActivityTitle(hoveredAct)} ({formatActivityRange(hoveredAct)})
                  </div>
                </div>
              </>
            )}
          </div>
        );
      })()}

      {/* 상단 헤더 & 여행 전환/새로 만들기 + 여행 지역 + 표시 시간 + 날짜 설정 */}
      <header className="header">
        <div className="header-left-brand">
          <div className="title-row">
            <h1>🗺️ 여행 일정 플래너</h1>
            <div className="history-btn-group">
              <button
                type="button"
                className="history-btn"
                onClick={handleUndo}
                disabled={historyCounts.undo === 0}
                title="실행 취소 (Ctrl + Z)"
              >
                ↶ 취소
              </button>
              <button
                type="button"
                className="history-btn"
                onClick={handleRedo}
                disabled={historyCounts.redo === 0}
                title="다시 실행 (Ctrl + Y)"
              >
                ↷ 다시하기
              </button>
            </div>
            <span className={`sync-badge ${syncStatus}`} title="PC와 휴대폰 간 2초 간격 자동 동기화">
              {syncStatus === 'synced' && `● 실시간 동기화됨${lastSyncedTime ? ` (${lastSyncedTime})` : ''}`}
              {syncStatus === 'saving' && '↻ 서버 저장 중...'}
              {syncStatus === 'loading' && '⏳ 데이터 불러오는 중...'}
              {syncStatus === 'offline' && '⚠ 오프라인 모드 (로컬 저장)'}
            </span>
          </div>
          <p className="subtitle">
            빈 칸 <b>드래그</b>: 생성 · <b>Ctrl+드래그</b>: 복사 · <b>Ctrl+Z</b>: 취소 · <b>Ctrl+Y</b>: 다시하기 · <b>Delete</b>: 삭제
          </p>
        </div>

        <div className="header-controls">
          {/* 선택 여행지 기준 단일 통화 오늘 환율 배지 (우측 상단 간략 표시) */}
          {(() => {
            const currMeta =
              SUPPORTED_CURRENCIES.find(c => c.code === selectedCurrency) || SUPPORTED_CURRENCIES[0];
            const latestPoint = fxSeries.length > 0 ? fxSeries[fxSeries.length - 1] : null;
            const firstPoint = fxSeries.length > 0 ? fxSeries[0] : null;
            const diffPct =
              latestPoint && firstPoint && firstPoint.krwValue > 0
                ? ((latestPoint.krwValue - firstPoint.krwValue) / firstPoint.krwValue) * 100
                : null;

            return (
              <div
                className="top-fx-badge"
                title={
                  latestPoint
                    ? `${currMeta.name} 오늘 환율 (${latestPoint.date})${
                        diffPct !== null ? ` · 3개월 ${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(1)}%` : ''
                      }`
                    : `${currMeta.name} 오늘 환율`
                }
              >
                <span>{currMeta.flag}</span>
                <span className="top-fx-pair">
                  {currMeta.unit} {currMeta.code}
                </span>
                <span className="top-fx-val">
                  {fxLoading
                    ? '조회중...'
                    : latestPoint
                    ? `${latestPoint.krwValue.toLocaleString('ko-KR', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}원`
                    : '-'}
                </span>
              </div>
            );
          })()}

          {/* 오른쪽 상단: 현재/저장된 여행 전환 버튼 + 여행 새로 만들기 버튼 */}
          <div className="trip-manager-box" ref={tripSwitcherRef}>
            <button
              type="button"
              className="active-trip-btn"
              onClick={() => setIsTripSwitcherOpen(prev => !prev)}
              title="클릭하여 저장된 다른 여행으로 전환하거나 관리합니다"
            >
              <span className="trip-btn-icon">🧳</span>
              <span className="trip-btn-text">
                {formatShortTripDate(activeTrip.startDate)}-{formatShortTripDate(activeTrip.endDate)}{' '}
                <b>{activeTrip.regionHint.trim() || '여행'}</b>
              </span>
              {trips.length > 1 && <span className="trip-count-pill">{trips.length}</span>}
              <span className="trip-caret">{isTripSwitcherOpen ? '▲' : '▼'}</span>
            </button>

            <button
              type="button"
              className="new-trip-btn"
              onClick={handleOpenNewTripModal}
              title="새로운 여행 일정표를 추가합니다"
            >
              + 여행 새로 만들기
            </button>

            <button
              type="button"
              className="auto-plan-btn"
              onClick={handleGenerateAutoItinerary}
              title="넣어둔 숙소·공항/역·필수 관광지를 기준으로 빈 시간에 하루 3끼 맛집, 추천 관광지, 이동수단을 자동으로 채웁니다"
            >
              ✨ 추천 일정 자동 짜기
            </button>

            <button
              type="button"
              className="rental-car-btn"
              onClick={handleOpenRentalModal}
              title="렌터카 대여 기간을 등록하면 해당 기간 동안 이동수단이 모두 자동차(🚗)로 표시됩니다"
            >
              🚗 렌터카 추가
            </button>

            <button
              type="button"
              className="auto-transport-btn"
              onClick={handleAutoFillTransports}
              title="일정 사이에 입력되지 않은 이동수단(도보/대중교통)과 분 단위 소요시간을 자동으로 채웁니다"
            >
              🚦 이동수단 자동 입력
            </button>

            <button
              type="button"
              className="refresh-transport-btn"
              onClick={handleRefreshAutoTransports}
              title="자동 입력된 이동수단과 분 단위 이동시간을 최신 거리 기준으로 다시 계산해 갱신합니다"
            >
              🔄 이동수단 갱신
            </button>

            <button
              type="button"
              className="delete-transport-btn"
              onClick={handleDeleteAutoTransports}
              title="자동 입력된 이동수단을 모두 삭제합니다"
            >
              🗑️ 자동 이동수단 삭제
            </button>

            {/* 만든 여행 목록 드롭다운 */}
            {isTripSwitcherOpen && (
              <div className="trip-dropdown-menu">
                <div className="trip-dropdown-header">
                  <span>내 여행 목록 ({trips.length}개)</span>
                  <span className="trip-dropdown-sub">클릭하면 해당 여행이 열립니다</span>
                </div>
                <div className="trip-dropdown-list">
                  {trips.map(t => {
                    const isCurrent = t.id === activeTrip.id;
                    const placeCount = t.activities.filter(a => !a.isTransport).length;
                    return (
                      <div
                        key={t.id}
                        className={`trip-dropdown-item ${isCurrent ? 'current' : ''}`}
                        onClick={() => handleSelectTrip(t.id)}
                      >
                        <div className="trip-item-main">
                          <span className="trip-item-title">
                            {isCurrent && <span className="current-dot">●</span>}
                            {formatShortTripDate(t.startDate)}-{formatShortTripDate(t.endDate)}{' '}
                            <b>{t.regionHint.trim() || '여행'}</b>
                          </span>
                          <span className="trip-item-meta">
                            일정 {placeCount}개
                          </span>
                        </div>
                        {trips.length > 1 && (
                          <button
                            type="button"
                            className="trip-item-delete"
                            onClick={e => handleDeleteTrip(e, t.id)}
                            title="이 여행 삭제"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="region-picker">
            <div className="date-input-group">
              <label>여행 지역 (지도 검색 기준)</label>
              <input
                type="text"
                className="region-input"
                placeholder="예: 일본 시즈오카 / 오사카"
                value={regionHint}
                onChange={e => setRegionHint(e.target.value)}
                title="한글 장소명만 입력했을 때 한국 장소로 잘못 검색되는 것을 막아줍니다"
              />
            </div>
          </div>

          {/* 차트 표시 시간 범위 설정 칸 */}
          <div className="time-range-picker">
            <div className="date-input-group">
              <label>표시 시간 (수면시간 숨김)</label>
              <div className="time-select-row">
                <select
                  value={displayStartHour}
                  onChange={e => handleChangeDisplayStartHour(Number(e.target.value))}
                  aria-label="차트 시작 시간"
                >
                  {Array.from({ length: 24 }).map((_, h) => (
                    <option key={h} value={h}>
                      {h.toString().padStart(2, '0')}:00
                    </option>
                  ))}
                </select>
                <span className="inline-tilde">~</span>
                <select
                  value={displayEndHour}
                  onChange={e => handleChangeDisplayEndHour(Number(e.target.value))}
                  aria-label="차트 종료 시간"
                >
                  {Array.from({ length: 24 }).map((_, idx) => {
                    const h = idx + 1;
                    return (
                      <option key={h} value={h}>
                        {h === 24 ? '24:00' : `${h.toString().padStart(2, '0')}:00`}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>
          </div>

          <div className="date-range-picker">
            <div className="date-input-group">
              <label>시작 날짜</label>
              <input
                type="date"
                value={startDate}
                onChange={e => setStartDate(e.target.value)}
              />
            </div>
            <span className="date-tilde">~</span>
            <div className="date-input-group">
              <label>종료 날짜</label>
              <input
                type="date"
                value={endDate}
                onChange={e => setEndDate(e.target.value)}
              />
            </div>
          </div>
        </div>
      </header>

      {/* 전체 일정 한눈에 보는 멀티데이 간트 차트 */}
      <main className="gantt-container">
        {autoPlanNotice && (
          <div className="auto-plan-confirm-banner" role="alert">
            <div className="auto-plan-banner-info">
              <span className="auto-plan-badge">안내</span>
              <span>{autoPlanNotice}</span>
            </div>
            <div className="auto-plan-banner-actions">
              <button
                type="button"
                className="auto-plan-cancel-btn"
                onClick={() => setAutoPlanNotice(null)}
              >
                닫기
              </button>
            </div>
          </div>
        )}

        {/* 추천 일정 자동 생성 후 적용 여부 확인 배너 */}
        {autoPlanSummary && (
          <div className="auto-plan-confirm-banner" role="alert">
            <div className="auto-plan-banner-info">
              <span className="auto-plan-badge">✨ 추천 일정 미리보기</span>
              <span>
                <b>{referenceAirport.name}</b> 주변 <b>맛집(도보 30분 이내) {autoPlanSummary.addedMeals}끼</b> ·{' '}
                <b>관광지(대중교통 1시간 30분 이내) {autoPlanSummary.addedSights}곳</b> ·{' '}
                <b>이동수단 {autoPlanSummary.addedTransports}개</b>가 배치되었습니다. 이대로 적용할까요?
              </span>
            </div>
            <div className="auto-plan-banner-actions">
              <button
                type="button"
                className="auto-plan-retry-btn"
                onClick={handleGenerateAutoItinerary}
              >
                ↻ 다른 조합으로 다시 짜기
              </button>
              <button
                type="button"
                className="auto-plan-cancel-btn"
                onClick={handleCancelAutoItinerary}
              >
                취소 (원래대로)
              </button>
              <button
                type="button"
                className="auto-plan-apply-btn"
                onClick={handleConfirmAutoItinerary}
              >
                ✓ 이대로 적용하기
              </button>
            </div>
          </div>
        )}
        {/* 일정표 상단 바: 왼쪽은 색깔 구분(범례), 오른쪽 빈칸은 교통이동 아이콘 드래그 팔레트 */}
        <div className="color-legend-bar">
          <div className="legend-left-section">
            <div className="legend-header">
              <span className="legend-title">🎨 색깔 구분 (드래그: 순서 변경 / 더블클릭: 의미 입력)</span>
              {selectedActivity && !selectedActivity.isTransport ? (
                <span className="legend-quick-hint active">
                  · <b>'{getEffectiveActivityTitle(selectedActivity)}'</b> 선택됨 → 색깔 클릭 시 즉시 변경
                </span>
              ) : (
                <span className="legend-quick-hint">
                  · 맨 앞 색깔이 새 일정 기본 색깔로 자동 적용됩니다
                </span>
              )}
            </div>
            <div className="legend-items">
              {colorOrder.map((color, index) => {
                const label = colorLabels[color] || '';
                const isEditingThis = editingLegendColor === color;
                const isSelectedActColor =
                  selectedActivity && !selectedActivity.isTransport && selectedActivity.color === color;
                const isDraggingThis = draggingLegendColor === color;
                const isDragOverThis = dragOverLegendColor === color;
                const isDefaultFirst = index === 0;

                return (
                  <div
                    key={color}
                    draggable={!isEditingThis}
                    onDragStart={e => handleLegendDragStart(e, color)}
                    onDragOver={e => handleLegendDragOver(e, color)}
                    onDragLeave={() => {
                      if (dragOverLegendColor === color) setDragOverLegendColor(null);
                    }}
                    onDrop={e => handleLegendDrop(e, color)}
                    onDragEnd={handleLegendDragEnd}
                    className={`legend-chip ${isSelectedActColor ? 'active-for-selected' : ''} ${
                      selectedActivity && !selectedActivity.isTransport ? 'clickable' : ''
                    } ${isDraggingThis ? 'dragging-chip' : ''} ${isDragOverThis ? 'drag-over-chip' : ''}`}
                    onClick={() => {
                      if (!isEditingThis && selectedActivity && !selectedActivity.isTransport) {
                        handleQuickApplyLegendColor(color);
                      }
                    }}
                    onDoubleClick={e => {
                      e.stopPropagation();
                      handleStartEditLegend(color);
                    }}
                    title={
                      isDefaultFirst
                        ? '기본 색깔 (새 일정 생성 시 자동 적용) · 드래그하여 순서 변경 / 더블클릭하여 이름 수정'
                        : '드래그하여 순서 변경 / 클릭하여 선택한 일정 색깔 변경 / 더블클릭하여 이름 수정'
                    }
                  >
                    <span className="legend-drag-grip" aria-hidden="true">⋮⋮</span>
                    <span className="legend-dot" style={{ backgroundColor: color }} />
                    {isEditingThis ? (
                      <input
                        type="text"
                        className="legend-inline-input"
                        autoFocus
                        placeholder="예: 맛집, 쇼핑"
                        value={editingLegendText}
                        onMouseDown={e => e.stopPropagation()}
                        onClick={e => e.stopPropagation()}
                        onDoubleClick={e => e.stopPropagation()}
                        onChange={e => setEditingLegendText(e.target.value)}
                        onBlur={handleSaveLegendLabel}
                        onKeyDown={e => {
                          if (e.key === 'Enter') handleSaveLegendLabel();
                          if (e.key === 'Escape') setEditingLegendColor(null);
                        }}
                      />
                    ) : (
                      <span className={`legend-text ${!label ? 'empty' : ''}`}>
                        {label || '더블클릭하여 입력'}
                      </span>
                    )}
                    {isDefaultFirst && !isEditingThis && (
                      <span className="default-color-badge">기본</span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 색깔 구분 줄 오른쪽 빈칸에 배치된 교통이동 아이콘 팔레트 */}
          <div className="legend-right-transport">
            <div className="legend-header">
              <span className="legend-title">🚦 교통이동 (꾹 잡아 일정 사이에 드래그)</span>
            </div>
            <div className="transport-inline-palette">
              {TRANSPORT_ITEMS.map(item => (
                <div
                  key={item.type}
                  className="transport-icon-chip"
                  style={{ borderColor: item.color }}
                  onMouseDown={e => handleTransportPaletteMouseDown(e, item.type)}
                  title={`${item.label}: 꾹 잡아서 아래 일정표의 두 일정 사이에 놓으세요`}
                >
                  <span className="transport-chip-emoji">{item.icon}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* 기준 공항 기반 일출/일몰 배경 안내 바 */}
        {firstDateSun && (
          <div className="sun-info-strip">
            <span>
              🌅 기준 공항: <b>{referenceAirport.name}</b>
            </span>
            <span className="sun-info-divider">|</span>
            <span>
              첫날 일출 <b>{formatHourMin(firstDateSun.sunriseHour)}</b> · 일몰{' '}
              <b>{formatHourMin(firstDateSun.sunsetHour)}</b> · 날씨/기온 자동 연동 (예보 기간 외 미래 일정은 <b>작년</b> 배지로 표시)
            </span>
          </div>
        )}

        {dateList.length === 0 ? (
          <div className="empty-date-warning">종료 날짜는 시작 날짜보다 같거나 뒤여야 합니다.</div>
        ) : (
          <div className="gantt-grid">
            {/* 설정한 표시 시간 범위 헤더 */}
            <div className="gantt-header-row">
              <div className="date-col-header">날짜 (요일)</div>
              <div
                className="time-header"
                style={{ gridTemplateColumns: `repeat(${visibleHoursCount}, 1fr)` }}
              >
                {Array.from({ length: visibleHoursCount }).map((_, i) => {
                  const hour = displayStartHour + i;
                  return (
                    <div key={hour} className="time-slot">
                      {hour}h
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 날짜별 타임라인 행 */}
            {dateList.map((date, dayIdx) => {
              const rowDayNum = dateToDayNum(date);
              const rowAbsStart = rowDayNum * 24;
              const rowAbsEnd = (rowDayNum + 1) * 24;

              const weekdayIdx = getWeekdayIndex(date);
              const weekdayLabel = WEEKDAYS[weekdayIdx];
              const dayTypeClass =
                weekdayIdx === 0 ? 'sunday' : weekdayIdx === 6 ? 'saturday' : 'weekday';

              const { sunriseHour, sunsetHour } = calculateSunTimes1Min(
                date,
                referenceAirport.lat,
                referenceAirport.lon,
                referenceAirport.tzOffset
              );

              const preSunriseStart = Math.max(displayStartHour, 0);
              const preSunriseEnd = Math.min(displayEndHour, sunriseHour);
              const hasPreSunriseShade = preSunriseEnd > preSunriseStart;
              const preSunriseLeftPct = ((preSunriseStart - displayStartHour) / visibleHoursCount) * 100;
              const preSunriseWidthPct = ((preSunriseEnd - preSunriseStart) / visibleHoursCount) * 100;

              const postSunsetStart = Math.max(displayStartHour, sunsetHour);
              const postSunsetEnd = Math.min(displayEndHour, 24);
              const hasPostSunsetShade = postSunsetEnd > postSunsetStart;
              const postSunsetLeftPct = ((postSunsetStart - displayStartHour) / visibleHoursCount) * 100;
              const postSunsetWidthPct = ((postSunsetEnd - postSunsetStart) / visibleHoursCount) * 100;

              const sunriseMarkerPct =
                sunriseHour >= displayStartHour && sunriseHour <= displayEndHour
                  ? ((sunriseHour - displayStartHour) / visibleHoursCount) * 100
                  : null;
              const sunsetMarkerPct =
                sunsetHour >= displayStartHour && sunsetHour <= displayEndHour
                  ? ((sunsetHour - displayStartHour) / visibleHoursCount) * 100
                  : null;

              let previewSeg: { left: number; width: number; label: string } | null = null;
              if (creatingState) {
                const startLinear = creatingState.startDayNum * visibleSlotsCount + creatingState.startSlot;
                const currLinear = creatingState.currentDayNum * visibleSlotsCount + creatingState.currentSlot;
                const minLinear = Math.min(startLinear, currLinear);
                const maxLinear = Math.max(startLinear, currLinear);

                const rowMinLinear = dayIdx * visibleSlotsCount;
                const rowMaxLinear = (dayIdx + 1) * visibleSlotsCount - 1;

                const segMinSlot = Math.max(rowMinLinear, minLinear) - rowMinLinear;
                const segMaxSlot = Math.min(rowMaxLinear, maxLinear) - rowMinLinear;

                if (segMaxSlot >= segMinSlot) {
                  const sHour = slotToHourOfDay(segMinSlot);
                  const eHour = slotToHourOfDay(segMaxSlot + 1);
                  previewSeg = {
                    left: (segMinSlot / visibleSlotsCount) * 100,
                    width: ((segMaxSlot - segMinSlot + 1) / visibleSlotsCount) * 100,
                    label: `${formatTime(sHour)} ~ ${formatTime(eHour)}`,
                  };
                }
              }

              let transportDropPreview: { left: number; width: number; icon: string } | null = null;
              if (
                paletteDragState &&
                paletteDragState.targetDayNum === rowDayNum &&
                paletteDragState.targetSlot !== null
              ) {
                const meta = getTransportMeta(paletteDragState.transportType);
                const startH = slotToHourOfDay(paletteDragState.targetSlot);
                const durH = Math.min(meta.defaultDuration, displayEndHour - startH);
                transportDropPreview = {
                  left: ((startH - displayStartHour) / visibleHoursCount) * 100,
                  width: (Math.max(0.5, durH) / visibleHoursCount) * 100,
                  icon: meta.icon,
                };
              }

              type RenderSegment = {
                keySuffix: string;
                activity: TravelActivity;
                visStart: number;
                visEnd: number;
                isStartSegment: boolean;
                isEndSegment: boolean;
                customTitle?: string;
                customSubTime?: string;
                segmentRole?: 'checkin' | 'checkout' | 'stay_morning' | 'stay_evening';
              };

              const rowSegments: RenderSegment[] = [];

              for (const activity of activities) {
                const actAbsStart = dateToDayNum(activity.date) * 24 + activity.startTime;
                const actAbsEnd = actAbsStart + activity.duration;

                const daySegStart = Math.max(rowAbsStart, actAbsStart) - rowAbsStart;
                const daySegEnd = Math.min(rowAbsEnd, actAbsEnd) - rowAbsStart;
                if (daySegEnd <= daySegStart) continue;

                const isRentalSpan = isRentalCarActivity(activity);
                const isMultiNightLodging =
                  !activity.isTransport &&
                  !isRentalSpan &&
                  activity.duration > 24 &&
                  (activity.duration >= 28 ||
                    /숙소|호텔|체크인|료칸|hotel|tomo fuji/i.test(`${activity.title} ${activity.location}`));

                if (isRentalSpan) {
                  const visStart = Math.max(displayStartHour, daySegStart);
                  const visEnd = Math.min(displayEndHour, daySegEnd);
                  if (visEnd > visStart) {
                    rowSegments.push({
                      keySuffix: 'rental',
                      activity,
                      visStart,
                      visEnd,
                      isStartSegment: actAbsStart >= rowAbsStart + displayStartHour,
                      isEndSegment: actAbsEnd <= rowAbsStart + displayEndHour,
                      customTitle: `🚗 ${getEffectiveActivityTitle(activity)} (${formatActivityRange(activity)})`,
                      customSubTime: '',
                    });
                  }
                } else if (isMultiNightLodging) {
                  const startDayNum = dateToDayNum(activity.date);
                  const endDayNum = Math.floor((actAbsEnd - 0.001) / 24);
                  const totalNights = Math.max(1, endDayNum - startDayNum);
                  const checkoutHour = actAbsEnd - endDayNum * 24;
                  const checkinHour = activity.startTime;

                  // 1) 체크인 첫날 밤 구간
                  if (rowDayNum === startDayNum) {
                    const visStart = Math.max(displayStartHour, checkinHour);
                    const visEnd = Math.min(displayEndHour, 24);
                    if (visEnd > visStart) {
                      rowSegments.push({
                        keySuffix: 'checkin',
                        activity,
                        visStart,
                        visEnd,
                        isStartSegment: true,
                        isEndSegment: false,
                        customTitle: `🏨 ${getEffectiveActivityTitle(activity)} 체크인 (${totalNights}박)`,
                        customSubTime: `체크인 ${formatTime(checkinHour)}`,
                        segmentRole: 'checkin',
                      });
                    }
                  }
                  // 2) 마지막 날 체크아웃 아침 구간
                  else if (rowDayNum === endDayNum) {
                    const visStart = Math.max(displayStartHour, 0);
                    const visEnd = Math.min(displayEndHour, checkoutHour);
                    if (visEnd > visStart) {
                      rowSegments.push({
                        keySuffix: 'checkout',
                        activity,
                        visStart,
                        visEnd,
                        isStartSegment: false,
                        isEndSegment: true,
                        customTitle: `↪ ${getEffectiveActivityTitle(activity)} 체크아웃`,
                        customSubTime: `체크아웃 ${formatTime(checkoutHour)}`,
                        segmentRole: 'checkout',
                      });
                    }
                  }
                  // 3) 중간 연박일 (예: 3박 중 2일차, 3일차):
                  //    - 아침 기상/출발 바 (00:00 ~ 체크아웃시각)
                  //    - 저녁 숙소 복귀 바 (체크인시각 ~ 24:00) -> 클릭 시 저녁 마지막 일정에서 숙소로 돌아오는 동선 표시!
                  else if (rowDayNum > startDayNum && rowDayNum < endDayNum) {
                    const nightIndex = rowDayNum - startDayNum + 1;
                    const mornVisStart = Math.max(displayStartHour, 0);
                    const mornVisEnd = Math.min(displayEndHour, checkoutHour);
                    if (mornVisEnd > mornVisStart) {
                      rowSegments.push({
                        keySuffix: 'stay-morn',
                        activity,
                        visStart: mornVisStart,
                        visEnd: mornVisEnd,
                        isStartSegment: false,
                        isEndSegment: false,
                        customTitle: `↪ 연박 중 (${nightIndex - 1}/${totalNights}박 완료) · 아침 출발`,
                        customSubTime: `~${formatTime(checkoutHour)} 출발`,
                        segmentRole: 'stay_morning',
                      });
                    }

                    const eveVisStart = Math.max(displayStartHour, checkinHour);
                    const eveVisEnd = Math.min(displayEndHour, 24);
                    if (eveVisEnd > eveVisStart) {
                      rowSegments.push({
                        keySuffix: 'stay-eve',
                        activity,
                        visStart: eveVisStart,
                        visEnd: eveVisEnd,
                        isStartSegment: false,
                        isEndSegment: false,
                        customTitle: `🏨 ${getEffectiveActivityTitle(activity)} 복귀 · 연박 (${nightIndex}/${totalNights}박)`,
                        customSubTime: `${formatTime(checkinHour)}~ 숙소 복귀`,
                        segmentRole: 'stay_evening',
                      });
                    }
                  }
                } else {
                  const visStart = Math.max(displayStartHour, daySegStart);
                  const visEnd = Math.min(displayEndHour, daySegEnd);
                  if (visEnd <= visStart) continue;

                  rowSegments.push({
                    keySuffix: 'single',
                    activity,
                    visStart,
                    visEnd,
                    isStartSegment: actAbsStart >= rowAbsStart + displayStartHour,
                    isEndSegment: actAbsEnd <= rowAbsStart + displayEndHour,
                  });
                }
              }

              const allSortedSegs = [...rowSegments].filter(s => !isRentalCarActivity(s.activity)).sort((a, b) => a.visStart - b.visStart);

              return (
                <div key={date} className={`gantt-day-row ${dayTypeClass}`}>
                  {(() => {
                    const dayWeather = weatherByDate[date];
                    return (
                      <div className={`date-label ${dayTypeClass}`}>
                        <div className="date-top-line">
                          <span className="day-badge">Day {dayIdx + 1}</span>
                          <span className="date-text">{date.slice(5)}</span>
                          <span className={`weekday-pill ${dayTypeClass}`}>({weekdayLabel})</span>
                        </div>
                        {dayWeather ? (
                          <div
                            className={`weather-inline-pill ${dayWeather.isForecast ? 'forecast' : 'historical'}`}
                            title={
                              dayWeather.isForecast
                                ? `${referenceAirport.name} 기상 예보: ${dayWeather.label} (최저 ${dayWeather.minTemp}°C / 최고 ${dayWeather.maxTemp}°C)`
                                : `예보 기간 전이라 작년(${dayWeather.sourceYear}년) 동일 날짜 기록을 표시합니다: ${dayWeather.label} (${dayWeather.minTemp}°/${dayWeather.maxTemp}°)`
                            }
                          >
                            <span>{dayWeather.icon}</span>
                            <span className="weather-temp-val">
                              {dayWeather.minTemp}°/{dayWeather.maxTemp}°
                            </span>
                            <span className={`weather-tag-mini ${dayWeather.isForecast ? 'forecast' : 'historical'}`}>
                              {dayWeather.isForecast ? '예보' : '작년'}
                            </span>
                          </div>
                        ) : (
                          <div className="sun-mini-times" title={`${referenceAirport.name} 기준 일출/일몰`}>
                            <span>☀{formatHourMin(sunriseHour)}</span>
                            <span>🌙{formatHourMin(sunsetHour)}</span>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  <div
                    className={`timeline-track ${dayTypeClass}`}
                    style={{ gridTemplateColumns: `repeat(${visibleHoursCount}, 1fr)` }}
                    ref={el => {
                      rowRefs.current[date] = el;
                    }}
                    onMouseDown={e => handleRowMouseDown(e, date)}
                  >
                    {hasPreSunriseShade && (
                      <div
                        className="night-shade-overlay pre-sunrise"
                        style={{
                          left: `${preSunriseLeftPct}%`,
                          width: `${preSunriseWidthPct}%`,
                        }}
                      />
                    )}

                    {hasPostSunsetShade && (
                      <div
                        className="night-shade-overlay post-sunset"
                        style={{
                          left: `${postSunsetLeftPct}%`,
                          width: `${postSunsetWidthPct}%`,
                        }}
                      />
                    )}

                    {sunriseMarkerPct !== null && (
                      <div
                        className="sun-boundary-line sunrise"
                        style={{ left: `${sunriseMarkerPct}%` }}
                        title={`일출 ${formatHourMin(sunriseHour)}`}
                      >
                        <span className="sun-marker-tag">☀{formatHourMin(sunriseHour)}</span>
                      </div>
                    )}

                    {sunsetMarkerPct !== null && (
                      <div
                        className="sun-boundary-line sunset"
                        style={{ left: `${sunsetMarkerPct}%` }}
                        title={`일몰 ${formatHourMin(sunsetHour)}`}
                      >
                        <span className="sun-marker-tag">🌙{formatHourMin(sunsetHour)}</span>
                      </div>
                    )}

                    {Array.from({ length: visibleHoursCount }).map((_, i) => (
                      <div key={i} className="grid-line" />
                    ))}

                    {previewSeg && (
                      <div
                        className="creating-preview-bar"
                        style={{
                          left: `${previewSeg.left}%`,
                          width: `${previewSeg.width}%`,
                        }}
                      >
                        {previewSeg.label}
                      </div>
                    )}

                    {transportDropPreview && (
                      <div
                        className="transport-drop-preview"
                        style={{
                          left: `${transportDropPreview.left}%`,
                          width: `${transportDropPreview.width}%`,
                        }}
                      >
                        <span className="connector-line" />
                        <div className="transport-icon-stack">
                          <span className="transport-icon-badge">{transportDropPreview.icon}</span>
                        </div>
                        <span className="connector-line" />
                      </div>
                    )}

                    {rowSegments.map(({ keySuffix, activity, visStart, visEnd, isStartSegment, isEndSegment, customTitle, customSubTime, segmentRole }) => {
                      const isSelected = activity.id === selectedActivityId;
                      const isHovered = activity.id === hoveredActivityId;
                      const isCopyingThis = movingState?.isCopy && movingState.activeId === activity.id;
                      const isMultiDay = !isStartSegment || !isEndSegment;
                      const isTransport = Boolean(activity.isTransport);
                      const transportMeta = isTransport ? getTransportMeta(activity.transportType) : null;
                      const categoryName = !isTransport ? colorLabels[activity.color] || '' : '';

                      let renderStart = visStart;
                      let renderEnd = visEnd;
                      if (isTransport) {
                        const otherSegs = allSortedSegs.filter(s => s.activity.id !== activity.id);
                        const prevSeg = [...otherSegs]
                          .reverse()
                          .find(s => s.visEnd <= visStart + 0.05 && visStart - s.visEnd <= 6);
                        const nextSeg = otherSegs.find(
                          s => s.visStart >= visEnd - 0.05 && s.visStart - visEnd <= 6
                        );
                        if (prevSeg) renderStart = Math.min(visStart, prevSeg.visEnd);
                        if (nextSeg) renderEnd = Math.max(visEnd, nextSeg.visStart);
                      }

                      const leftPct = ((renderStart - displayStartHour) / visibleHoursCount) * 100;
                      const widthPct = Math.max(
                        (0.5 / visibleHoursCount) * 100,
                        ((renderEnd - renderStart) / visibleHoursCount) * 100
                      );

                      const shapeClass = `${isStartSegment ? 'seg-start' : 'seg-cont-left'} ${
                        isEndSegment ? 'seg-end' : 'seg-cont-right'
                      }`;

                      return (
                        <div
                          key={`${activity.id}-${date}-${keySuffix}`}
                          className={`activity-bar ${isTransport ? 'is-transport-connector' : ''} ${isRentalCarActivity(activity) ? 'is-rental-ribbon' : ''} ${shapeClass} ${
                            isSelected ? 'selected' : ''
                          } ${isHovered ? 'hovered' : ''} ${isCopyingThis ? 'copying' : ''}`}
                          style={{
                            left: `${leftPct}%`,
                            width: `${widthPct}%`,
                            backgroundColor: isTransport ? undefined : activity.color,
                          }}
                          onMouseEnter={e => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            setHoveredActivityId(activity.id);
                            setHoverTooltipPos({
                              x: rect.left + rect.width / 2,
                              y: rect.top,
                            });
                          }}
                          onMouseLeave={() => {
                            setHoveredActivityId(null);
                            setHoverTooltipPos(null);
                          }}
                          onMouseDown={e => {
                            setSelectedSegmentContext({ date, visStart, role: segmentRole });
                            handleBarMouseDown(e, activity);
                          }}
                          onDoubleClick={e => {
                            e.stopPropagation();
                            setEditingActivity({ ...activity });
                          }}
                        >
                          {isCopyingThis && isStartSegment && (
                            <div className="copy-mode-badge">+ 복사 중</div>
                          )}

                          {isStartSegment && (
                            <div
                              className="resize-handle left"
                              onMouseDown={e => handleResizeMouseDown(e, activity, 'left')}
                              title="드래그하여 시작 시간/날짜 조절"
                            />
                          )}

                          {isTransport ? (
                            <div className="transport-connector-inner">
                              <span
                                className="connector-line"
                                style={{ backgroundColor: transportMeta?.color }}
                              />
                              <div className="transport-icon-stack">
                                <span
                                  className="transport-icon-badge"
                                  style={{ borderColor: transportMeta?.color }}
                                >
                                  {transportMeta?.icon}
                                </span>
                                {activity.location && activity.location.trim().endsWith('분') && (
                                  <span className="transport-duration-sub">
                                    {activity.location.trim()}
                                  </span>
                                )}
                              </div>
                              <span
                                className="connector-line"
                                style={{ backgroundColor: transportMeta?.color }}
                              />
                            </div>
                          ) : (
                            <div className="bar-content">
                              <span className="bar-title">
                                {customTitle ? (
                                  customTitle
                                ) : (
                                  <>
                                    {!isStartSegment && '↪ '}
                                    {categoryName ? `[${categoryName}] ` : ''}
                                    {getEffectiveActivityTitle(activity)}
                                    {!isEndSegment && ' →'}
                                  </>
                                )}
                              </span>
                              <span className="bar-time">
                                {customSubTime
                                  ? customSubTime
                                  : isMultiDay
                                  ? formatActivityRange(activity)
                                  : `${formatTime(visStart)}-${formatTime(visEnd)}`}
                                {activity.location.trim() ? ` · 📍${activity.location}` : ''}
                              </span>
                            </div>
                          )}

                          {isEndSegment && (
                            <div
                              className="resize-handle right"
                              onMouseDown={e => handleResizeMouseDown(e, activity, 'right')}
                              title="드래그하여 종료 시간 조절 (아래 날짜로 끌면 다음날까지 연장)"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* 하단 구글 지도 대중교통 동선 패널 */}
      <section className="map-section">
        {selectedActivity ? (
          <>
            <div className="map-header">
              <div className="route-flow">
                <div className="route-node prev">
                  <span className="node-label">출발 (앞 장소)</span>
                  <span className="node-name">
                    {originAct ? (
                      <>
                        {originAct.title}
                        <span className="node-loc"> · 📍{originQuery}</span>
                      </>
                    ) : (
                      '앞 장소 없음 (첫 일정)'
                    )}
                  </span>
                </div>

                <span className="route-arrow">
                  {isSelectedTransport && (
                    <span className="via-transport-tag">
                      {getTransportMeta(selectedActivity.transportType).icon}{' '}
                      {getTransportMeta(selectedActivity.transportType).label} 연결
                    </span>
                  )}
                  {effectiveTransitMode === 'r' ? '🚇➔' : effectiveTransitMode === 'w' ? '🚶➔' : '🚗➔'}
                </span>

                <div className="route-node current">
                  <span className="node-label">도착 ({isSelectedTransport ? '다음 장소' : '선택한 장소'})</span>
                  <span className="node-name">
                    {destAct ? (
                      <>
                        {destAct.title}
                        <span className="node-loc"> · 📍{destQuery}</span>
                      </>
                    ) : (
                      '다음 장소 없음'
                    )}
                  </span>
                </div>
              </div>

              <div className="map-header-actions">
                {originAct && destAct && (
                  <div className="transit-mode-tabs">
                    <button
                      className={`mode-btn ${effectiveTransitMode === 'r' ? 'active' : ''}`}
                      onClick={() => setTransitMode('r')}
                    >
                      🚇 대중교통
                    </button>
                    <button
                      className={`mode-btn ${effectiveTransitMode === 'w' ? 'active' : ''}`}
                      onClick={() => setTransitMode('w')}
                    >
                      🚶 도보
                    </button>
                    <button
                      className={`mode-btn ${effectiveTransitMode === 'd' ? 'active' : ''}`}
                      onClick={() => setTransitMode('d')}
                    >
                      🚗 자동차
                    </button>
                  </div>
                )}

                <button
                  className="header-delete-btn"
                  onClick={() => handleDeleteActivity(selectedActivity.id)}
                  title="키보드 Delete 키를 눌러도 삭제됩니다"
                >
                  삭제 (Del)
                </button>

                <a
                  href={buildExternalDirectionsUrl()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="external-map-btn"
                >
                  {originAct && destAct ? '구글 지도에서 대중교통 상세 보기 ↗' : '구글 지도에서 열기 ↗'}
                </a>
              </div>
            </div>

            <div className="map-frame-wrapper">
              <iframe
                key={`${originQuery}-${destQuery}-${effectiveTransitMode}`}
                title="Google Map Transit Route"
                className="google-map-iframe"
                loading="lazy"
                src={buildEmbedMapUrl()}
              />
            </div>
          </>
        ) : (
          <div className="map-placeholder">
            차트에서 일정을 클릭하면 <b>교통이동 아이콘을 제외한 앞 장소 → 선택한 장소까지의 대중교통 동선</b>이 구글 지도로 표시됩니다.
          </div>
        )}
      </section>

      {/* 여행 새로 만들기 모달 */}
      {isNewTripModalOpen && (
        <div className="modal-overlay" onClick={() => setIsNewTripModalOpen(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h2>🧳 여행 새로 만들기</h2>

            <div className="form-group">
              <label>여행 지역 (지도 검색 및 일출/일몰 기준)</label>
              <input
                type="text"
                autoFocus
                placeholder="예: 일본 오사카 / 후쿠오카 / 삿포로"
                value={newTripRegion}
                onChange={e => setNewTripRegion(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleCreateNewTrip()}
              />
            </div>

            <div className="form-row">
              <div className="form-group">
                <label>시작 날짜</label>
                <input
                  type="date"
                  value={newTripStartDate}
                  onChange={e => setNewTripStartDate(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>종료 날짜</label>
                <input
                  type="date"
                  value={newTripEndDate}
                  onChange={e => setNewTripEndDate(e.target.value)}
                />
              </div>
            </div>

            <div className="modal-actions">
              <div />
              <div className="right-actions">
                <button className="cancel-btn" onClick={() => setIsNewTripModalOpen(false)}>
                  취소
                </button>
                <button className="confirm-btn" onClick={handleCreateNewTrip}>
                  새 여행 만들기
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 더블클릭 일정 / 교통이동 수정 모달 */}
            {/* 렌터카 대여 일정 추가 모달 */}
      {isRentalModalOpen && (
        <div className="modal-overlay" onClick={() => setIsRentalModalOpen(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h2>🚗 렌터카 대여 일정 추가</h2>
            <p className="modal-helper-desc">
              설정한 대여 기간 동안은 모든 이동수단이 <b>자동차(🚗)</b>로 자동 표시됩니다.
            </p>

            <div className="form-group">
              <label>렌터카 이름 / 차량 메모</label>
              <input
                type="text"
                autoFocus
                placeholder="예: 도요타 렌터카 시즈오카점 / 야리스"
                value={rentalTitle}
                onChange={e => setRentalTitle(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label>인수·반납 지점 (선택)</label>
              <input
                type="text"
                placeholder="예: 시즈오카 공항 렌터카 카운터"
                value={rentalLocation}
                onChange={e => setRentalLocation(e.target.value)}
              />
            </div>

            <div className="form-row">
              <div className="form-group">
                <label>인수 날짜</label>
                <input
                  type="date"
                  value={rentalPickupDate}
                  onChange={e => setRentalPickupDate(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>인수 시간 (0~23.5)</label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="23.5"
                  value={rentalPickupHour}
                  onChange={e => setRentalPickupHour(parseFloat(e.target.value) || 0)}
                />
              </div>
            </div>

            <div className="form-row">
              <div className="form-group">
                <label>반납 날짜</label>
                <input
                  type="date"
                  value={rentalReturnDate}
                  onChange={e => setRentalReturnDate(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>반납 시간 (0~24)</label>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  max="24"
                  value={rentalReturnHour}
                  onChange={e => setRentalReturnHour(parseFloat(e.target.value) || 0.5)}
                />
              </div>
            </div>

            <div className="modal-actions">
              <div />
              <div className="right-actions">
                <button className="cancel-btn" onClick={() => setIsRentalModalOpen(false)}>
                  취소
                </button>
                <button className="confirm-btn" onClick={handleCreateRentalCar}>
                  렌터카 일정 등록
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {editingActivity && (
        <div className="modal-overlay" onClick={() => setEditingActivity(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h2>{editingActivity.isTransport ? '교통이동 설정' : '일정 상세 설정'}</h2>

            {editingActivity.isTransport && (
              <div className="form-group">
                <label>교통 수단 아이콘 선택</label>
                <div className="modal-transport-grid">
                  {TRANSPORT_ITEMS.map(item => (
                    <button
                      type="button"
                      key={item.type}
                      className={`modal-color-chip ${
                        editingActivity.transportType === item.type ? 'selected' : ''
                      }`}
                      onClick={() =>
                        setEditingActivity({
                          ...editingActivity,
                          transportType: item.type,
                          color: item.color,
                          title: `${item.label} 이동`,
                        })
                      }
                    >
                      <span>{item.icon}</span>
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {!editingActivity.isTransport && (
              <>
                <div className="form-group">
                  <label>일정 이름</label>
                  <input
                    type="text"
                    autoFocus
                    placeholder="예: 꿈의 대교 관람 / 숙소 체크인"
                    value={editingActivity.title}
                    onChange={e => setEditingActivity({ ...editingActivity, title: e.target.value })}
                    onKeyDown={e => e.key === 'Enter' && handleSaveEdit()}
                  />
                </div>

                <div className="form-group">
                  <label>구글 지도 장소명 (정확한 검색을 위해 지역명 포함 권장)</label>
                  <input
                    type="text"
                    placeholder="예: 시즈오카 꿈의 대교 / 夢の大橋"
                    value={editingActivity.location}
                    onChange={e => setEditingActivity({ ...editingActivity, location: e.target.value })}
                    onKeyDown={e => e.key === 'Enter' && handleSaveEdit()}
                  />
                </div>
              </>
            )}

            <div className="form-row">
              <div className="form-group">
                <label>시작 날짜</label>
                <input
                  type="date"
                  value={editingActivity.date}
                  onChange={e => setEditingActivity({ ...editingActivity, date: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>시작 시간 (0~23.5)</label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="23.5"
                  value={editingActivity.startTime}
                  onChange={e =>
                    setEditingActivity({ ...editingActivity, startTime: parseFloat(e.target.value) || 0 })
                  }
                />
              </div>
            </div>

            <div className="form-group">
              <label>총 소요 시간 (시간 단위 · 24시간 초과 입력 시 다음날로 자동 연결)</label>
              <input
                type="number"
                step="0.5"
                min="0.5"
                max="240"
                value={editingActivity.duration}
                onChange={e =>
                  setEditingActivity({
                    ...editingActivity,
                    duration: Math.max(0.5, parseFloat(e.target.value) || 0.5),
                  })
                }
              />
            </div>

            {!editingActivity.isTransport && (
              <>
                <div className="form-group">
                  <label className="rental-checkbox-label">
                    <input
                      type="checkbox"
                      checked={Boolean(editingActivity.isRentalCar)}
                      onChange={e =>
                        setEditingActivity({
                          ...editingActivity,
                          isRentalCar: e.target.checked,
                          color: e.target.checked ? '#e67700' : editingActivity.color,
                        })
                      }
                    />
                    <span>🚗 렌터카 대여 기간으로 지정 (이 기간 동안 이동수단 자동차 자동 적용)</span>
                  </label>
                </div>

                <div className="form-group">
                  <label>대표 이미지 URL (비워두면 장소에 맞는 대표 이미지 자동 표시)</label>
                  <input
                    type="text"
                    placeholder="https://... (직접 지정할 이미지 주소가 있을 때만 입력)"
                    value={editingActivity.imageUrl || ''}
                    onChange={e => setEditingActivity({ ...editingActivity, imageUrl: e.target.value })}
                  />
                </div>
              </>
            )}

            {!editingActivity.isTransport && (
              <div className="form-group">
                <label>카테고리 색상</label>
                <div className="modal-color-grid">
                  {colorOrder.map(c => (
                    <button
                      type="button"
                      key={c}
                      className={`modal-color-chip ${editingActivity.color === c ? 'selected' : ''}`}
                      onClick={() => setEditingActivity({ ...editingActivity, color: c })}
                    >
                      <span className="color-dot" style={{ backgroundColor: c }} />
                      <span>{colorLabels[c] || '미지정'}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="modal-actions">
              <button
                className="delete-btn"
                onClick={() => handleDeleteActivity(editingActivity.id)}
              >
                삭제
              </button>
              <div className="right-actions">
                <button className="cancel-btn" onClick={() => setEditingActivity(null)}>
                  취소
                </button>
                <button className="confirm-btn" onClick={handleSaveEdit}>
                  저장
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
