import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import Constants from 'expo-constants';
import { useNavigation, useRouter } from 'expo-router';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Alert,
  Animated,
  Dimensions,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { API_BASE_URL } from '../../constants/api';
import { brandLogoUrl } from '../../utils/carBrand';

const IS_EXPO_GO = Constants.appOwnership === 'expo';
// eslint-disable-next-line @typescript-eslint/no-var-requires
let Notifications: typeof import('expo-notifications') | null = null;
try {
  Notifications = require('expo-notifications') as typeof import('expo-notifications');
} catch (_) {}

const NOTIFICATION_CHANNEL_ID = 'cavior-alerts';
const NOTIFICATION_SOUND = 'carvior_premium_beer_ad_notification';
// 자동배정 확정("배정되었습니다")과 미배정 신규 요청 브로드캐스트("도착했습니다")는
// 서로 다른 상황이라 알림음도 구분되게 별도 채널로 분리 — 백엔드 sendPush의 channelId와 매칭됨.
const NOTIFICATION_CHANNEL_AUTO_ASSIGNED = 'cavior-auto-assigned';
const NOTIFICATION_CHANNEL_NEW_REQUEST = 'cavior-new-request';
// 이미 배정된 건을 관리자가 나중에 고쳤을 때(고객번호 추가/관리자메모 변경) 오는 "확인해주세요"
// 알림 전용 채널 — 백엔드 bookings.service.ts의 PUSH_CHANNEL_BOOKING_UPDATED와 매칭됨.
const NOTIFICATION_CHANNEL_BOOKING_UPDATED = 'cavior-booking-updated';

if (!IS_EXPO_GO) {
  Notifications?.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
    }),
  });

  if (Platform.OS === 'android') {
    Notifications?.setNotificationChannelAsync(NOTIFICATION_CHANNEL_ID, {
      name: '카비어 알림',
      importance: Notifications.AndroidImportance.HIGH,
      sound: NOTIFICATION_SOUND,
    });
    Notifications?.setNotificationChannelAsync(NOTIFICATION_CHANNEL_AUTO_ASSIGNED, {
      name: '카비어 자동배정',
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'carvior_auto_assigned',
    });
    Notifications?.setNotificationChannelAsync(NOTIFICATION_CHANNEL_NEW_REQUEST, {
      name: '카비어 신규 요청',
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'carvior_new_request',
    });
    Notifications?.setNotificationChannelAsync(NOTIFICATION_CHANNEL_BOOKING_UPDATED, {
      name: '카비어 예약 정보 수정',
      importance: Notifications.AndroidImportance.DEFAULT,
      sound: 'carvior_booking_updated',
    });
  }
}

const { width: SCREEN_W } = Dimensions.get('window');
const DRAWER_W = SCREEN_W * 0.72;

// 30분 단위로 08:00~11:30(오전), 12:00~22:00(오후) 슬롯 생성.
// includeEndHalf=true면 endHour:30까지(오전 마지막 11:30), false면 endHour:00에서 끊음(오후 마지막 22:00, 22:30은 없음)
const buildHalfHourSlots = (startHour: number, endHour: number, includeEndHalf: boolean): string[] => {
  const pad = (n: number) => String(n).padStart(2, '0');
  const slots: string[] = [];
  for (let h = startHour; h < endHour; h++) {
    slots.push(`${pad(h)}:00`, `${pad(h)}:30`);
  }
  slots.push(`${pad(endHour)}:00`);
  if (includeEndHalf) slots.push(`${pad(endHour)}:30`);
  return slots;
};
const AM_TIMES = buildHalfHourSlots(8, 11, true);
const PM_TIMES = buildHalfHourSlots(12, 22, false);
const DAY_KO = ['일', '월', '화', '수', '목', '금', '토'];

function formatPhone(raw?: string | null): string {
  if (!raw) return '';
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length === 11) return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) {
    return digits.startsWith('02')
      ? `${digits.slice(0, 2)}-${digits.slice(2, 6)}-${digits.slice(6)}`
      : `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  return raw;
}

const toYMD = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const getDateStrip = (count = 30) => {
  const today = new Date();
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(today);
    d.setDate(today.getDate() + i);
    return d;
  });
};

const formatKoreanDate = (ymd: string) => {
  if (!ymd || ymd.length < 10) return '';
  const d = new Date(ymd);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
};

interface DiagnosisItem {
  id: string | number;
  status: string;
  // 계좌이체 신청 건은 status가 PENDING이어도 관리자가 입금 확인하기 전까진(false)
  // 진단사한테 "예약 요청"으로 노출되면 안 됨 — 카드결제 등은 항상 true
  depositConfirmed?: boolean;
  paymentMethod?: string | null;
  carOwner: string;
  carNumber: string;
  carModel?: string;
  carSpecManufacturer?: string;
  carSpecModel?: string;
  carSpecBadge?: string;
  confirmMessageSentAt?: string | null;
  confirmMessageSentTo?: 'customer' | 'dealer' | null;
  dealerName?: string | null;
  dealerContact?: string | null;
  listingUrl?: string | null;
  contact?: string;
  customerContact?: string | null;
  address: string;
  detailAddress: string;
  additionalMemo?: string | null;
  preferredDateTime: string;
  source: string;
  // 상품구분 — 구매동행/비대면검차. 둘 다 카비어가 고객에게 직접 받는 건이라 진단비를
  // 현장에서 바로 지급하고 월정산에는 0원으로 잡힌다(settlement-history.tsx와 같은 기준).
  requestType?: 'PURCHASE_ESCORT' | 'REMOTE_INSPECTION' | null;
  serviceType?: string;
  assignedDriverId?: string | null;
  assignedDriverName?: string | null;
  assignedByAgentId?: string | null;
  roundingRequested?: boolean;
  driverMemo?: string | null;
  adminMemo?: string | null;
  isUrgent?: boolean;
  isExportBooking?: boolean;
  remoteTier?: 'semi_remote' | 'remote' | null;
  nearestDriverKm?: number | null;
  // 묶음 진단 — 같은 날 같은 장소의 여러 대. 서버가 판정해서 내려준다.
  bundleKey?: string | null;
  bundleSize?: number;
  phoneNumber?: string;
  updatedAt?: string;
  completedAt?: string;
  firstCompletedAt?: string;
}

interface Theme {
  background: string;
  card: string;
  textMain: string;
  textSub: string;
  border: string;
  accent: string;
  tabBar: string;
  buttonSub: string;
  modalBg: string;
  timeSlotBg: string;
}

interface DateFilterStripProps {
  filterDate: string;
  upcomingDates: string[];
  onSelect: (date: string) => void;
  theme: Theme;
}

function DateFilterStrip({ filterDate, upcomingDates, onSelect, theme }: DateFilterStripProps) {
  const today = new Date();
  const todayYmd = toYMD(today);

  // 오늘부터 한 달(30일)간 칩으로 표시 — 넘치면 가로 스크롤로 드래그해서 봄.
  // 예전엔 "이번주 일~토" 고정 주간이라, 예를 들어 금요일에 보면 모레(일요일)가 "다음주"로
  // 취급되어 목록에 실제 예약이 있는데도 칩에서 통째로 빠지는 버그가 있었음
  const weekStart = new Date(today);
  const weekEnd = new Date(today);
  weekEnd.setDate(today.getDate() + 29);
  const weekStartYmd = toYMD(weekStart);
  const weekEndYmd = toYMD(weekEnd);
  const thisWeekDates = upcomingDates.filter(ymd => ymd >= weekStartYmd && ymd <= weekEndYmd);

  const selectedShadow = {
    backgroundColor: theme.card,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 6,
    elevation: 4,
  };

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={[
        styles.dateStripScroll,
        {
          height: 72,
          minHeight: 72,
          maxHeight: 72,
          backgroundColor: theme.background,
        },
      ]}
      contentContainerStyle={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 8,
        paddingVertical: 6,
        gap: 6,
        height: 72,
      }}
    >
      <TouchableOpacity
        style={[
          styles.dateChip,
          styles.dateChipFixed,
          { backgroundColor: theme.card },
          filterDate === 'all' && selectedShadow,
        ]}
        onPress={() => onSelect('all')}
      >
        <Text
          style={[
            styles.dateChipAllText,
            {
              color: filterDate === 'all' ? theme.accent : theme.textMain,
            },
          ]}
        >
          전체
        </Text>
      </TouchableOpacity>

      {thisWeekDates.map(ymd => {
        const d = new Date(ymd);
        const isSelected = filterDate === ymd;
        const isToday = ymd === todayYmd;

        return (
          <TouchableOpacity
            key={ymd}
            style={[
              styles.dateChip,
              styles.dateChipFixed,
              { backgroundColor: theme.card },
              isSelected && selectedShadow,
            ]}
            onPress={() => onSelect(ymd)}
          >
            <Text
              style={[
                styles.dateChipDay,
                {
                  color: isSelected ? theme.accent : theme.textSub,
                },
              ]}
            >
              {isToday ? '오늘' : DAY_KO[d.getDay()]}
            </Text>

            <Text
              style={[
                styles.dateChipNum,
                {
                  color: isSelected ? theme.accent : theme.textMain,
                },
              ]}
            >
              {d.getDate()}
            </Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
}

const CANCEL_REASONS = [
  { id: '진단사 사정', label: '진단사 사정' },
  {
    id: '판매자의 예약 취소',
    label: '판매자의 예약 취소',
    note: '진단일시가 내 활성시간(스케줄) 안이면 페널티가 부과됩니다. 활성시간 밖이면 페널티는 없습니다.',
  },
  { id: '판매자 노쇼', label: '판매자 노쇼', note: '현장 사진 2장을 촬영해 주세요. (헛걸음 보상 확인용)' },
];


// 날짜·시간 선택 UI — "예약 시간 변경"과 "예약 취소(판매자가 요청한 시간)" 두 곳에서 같은
// 방식으로 고르게 하려고 컴포넌트로 뺐다. 취소할 때 판매자가 원한 시간을 받아야
// "그 시간에 갈 수 있었는지"를 서버가 제대로 판정할 수 있다.
function DateTimePicker({
  date, time, onDate, onTime, theme,
}: {
  date: string;
  time: string;
  onDate: (v: string) => void;
  onTime: (v: string) => void;
  theme: any;
}) {
  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.timeDateScroll} contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}>
        {getDateStrip(30).map(d => {
          const ymd = toYMD(d);
          const isSelected = date === ymd;
          const isToday = ymd === toYMD(new Date());
          return (
            <TouchableOpacity
              key={ymd}
              style={[styles.timeDateChip, { backgroundColor: isSelected ? theme.textMain : theme.timeSlotBg }]}
              onPress={() => onDate(ymd)}
            >
              <Text style={[styles.timeDateChipDay, { color: isSelected ? theme.modalBg : theme.textSub }]}>
                {isToday ? '오늘' : DAY_KO[d.getDay()]}
              </Text>
              <Text style={[styles.timeDateChipNum, { color: isSelected ? theme.modalBg : theme.textMain }]}>
                {d.getDate()}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
      <View style={[styles.timeDivider, { backgroundColor: theme.border }]} />
      <Text style={[styles.ampmLabel, { color: theme.textMain }]}>오전</Text>
      <View style={styles.timeGrid}>
        {AM_TIMES.map(t => (
          <TouchableOpacity
            key={t}
            style={[styles.timeSlotBtn, { backgroundColor: time === t ? theme.textMain : theme.timeSlotBg }]}
            onPress={() => onTime(t)}
          >
            <Text style={[styles.timeSlotText, { color: time === t ? theme.modalBg : theme.textMain }]}>{t}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={[styles.ampmLabel, { color: theme.textMain }]}>오후</Text>
      <View style={styles.timeGrid}>
        {PM_TIMES.map(t => (
          <TouchableOpacity
            key={t}
            style={[styles.timeSlotBtn, { backgroundColor: time === t ? theme.textMain : theme.timeSlotBg }]}
            onPress={() => onTime(t)}
          >
            <Text style={[styles.timeSlotText, { color: time === t ? theme.modalBg : theme.textMain }]}>{t}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </>
  );
}

export default function DiagnosisManagement() {
  const systemTheme = useColorScheme();
  const isDark = systemTheme === 'dark';
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();

  const theme: Theme = {
    background: isDark ? '#111' : '#f8f9fa',
    card: isDark ? '#1a1a1a' : '#fff',
    textMain: isDark ? '#fff' : '#000',
    textSub: isDark ? '#888' : '#666',
    border: isDark ? '#222' : '#eee',
    accent: '#63489a',
    tabBar: isDark ? '#000' : '#fff',
    buttonSub: isDark ? '#2A2A2A' : '#f1f3f5',
    modalBg: isDark ? '#1a1a1a' : '#fff',
    timeSlotBg: isDark ? '#2a2a2a' : '#f0f0f0',
  };

  const [activeTab, setActiveTab] = useState<'upcoming' | 'request' | 'completed'>('upcoming');
  const [requestCount, setRequestCount] = useState(0);
  const [menuVisible, setMenuVisible] = useState(false);
  const drawerAnim = useRef(new Animated.Value(DRAWER_W)).current;

  const openDrawer = useCallback(() => {
    setMenuVisible(true);
    Animated.timing(drawerAnim, { toValue: 0, duration: 250, useNativeDriver: true }).start();
  }, [drawerAnim]);

  const closeDrawer = useCallback(() => {
    Animated.timing(drawerAnim, { toValue: DRAWER_W, duration: 220, useNativeDriver: true }).start(() => setMenuVisible(false));
  }, [drawerAnim]);

  const [allData, setAllData] = useState<DiagnosisItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [ratingMap, setRatingMap] = useState<Record<string, number>>({});

  const [isNavModalVisible, setNavModalVisible] = useState(false);
  const [isContactModalVisible, setContactModalVisible] = useState(false);
  const [selectedItem, setSelectedItem] = useState<DiagnosisItem | null>(null);

  const [currentDriverId, setCurrentDriverId] = useState<string | null>(null);
  const [currentDriverName, setCurrentDriverName] = useState<string | null>(null);
  // 발주사 자체접수(외주) 건을 볼 수 있는 진단사인지 — 관리자가 대시보드에서 설정
  const [canHandleOutsourced, setCanHandleOutsourced] = useState(false);
  // 근무시간(스케줄) 안이라도 원거리 이동 등으로 잠깐 자동배정·신규접수 알림에서 빠지고 싶을 때 끄는 스위치
  const [isActiveOn, setIsActiveOn] = useState(true);
  const [togglingActive, setTogglingActive] = useState(false);

  const [filterDate, setFilterDate] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [timeChangeItem, setTimeChangeItem] = useState<DiagnosisItem | null>(null);
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedTime, setSelectedTime] = useState('');
  const [timeChanging, setTimeChanging] = useState(false);

  const [moreOptionsItem, setMoreOptionsItem] = useState<DiagnosisItem | null>(null);
  // 현장에서 "같은 장소에 한 대 더 있다"고 붙일 때 쓰는 입력창
  const [bundleAddItem, setBundleAddItem] = useState<DiagnosisItem | null>(null);
  const [bundleCarNumber, setBundleCarNumber] = useState('');
  const [bundleSaving, setBundleSaving] = useState(false);
  const [cancelItem, setCancelItem] = useState<DiagnosisItem | null>(null);
  const [contactEditItem, setContactEditItem] = useState<DiagnosisItem | null>(null);
  const [contactEditValue, setContactEditValue] = useState('');
  const [memoEditItem, setMemoEditItem] = useState<DiagnosisItem | null>(null);
  const [memoEditValue, setMemoEditValue] = useState('');
  const [memoSaving, setMemoSaving] = useState(false);
  const [requestInfoItem, setRequestInfoItem] = useState<DiagnosisItem | null>(null);
  const [isAgentTier, setIsAgentTier] = useState(false);
  const [driverTier, setDriverTier] = useState<'general' | 'certified' | 'agent'>('general');
  // 내 차량번호("내 스케줄"에서 등록) — 차주에게 보내는 확정문자에 넣어 출입등록에 쓰게 한다
  const [myCarNumber, setMyCarNumber] = useState('');
  const [roundingSaving, setRoundingSaving] = useState(false);
  const [agentAssignItem, setAgentAssignItem] = useState<DiagnosisItem | null>(null);
  const [agentDriverList, setAgentDriverList] = useState<{ id: number; name: string }[]>([]);
  const [agentAssigning, setAgentAssigning] = useState(false);
  const [contactSaving, setContactSaving] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  // "판매자의 예약 취소"일 때 판매자가 새로 요청한 방문 시간. 이 값이 있어야 서버가
  // "그 시간에 갈 수 있었는지"로 페널티 여부를 제대로 판정한다(원래 시간으로 판정하면
  // 자동배정이 애초에 활동시간 안인 건만 주기 때문에 항상 "갈 수 있었다"가 된다).
  const [cancelNewDate, setCancelNewDate] = useState('');
  const [cancelNewTime, setCancelNewTime] = useState('');
  // 판매자 노쇼 증빙 — 갤러리 선택은 막고 즉석 촬영만 받는다. 메신저를 거친 사진은 EXIF가
  // 지워지고 편집도 쉬워서 증빙이 안 되기 때문. 셔터를 누른 그 순간의 시각·GPS를 앱이 직접
  // 기록해서 보내면 서버가 예약 시각·방문 주소와 대조할 수 있다.
  const [noshowShots, setNoshowShots] = useState<{ uri: string; takenAt: string; lat: number | null; lng: number | null }[]>([]);
  const [noshowUploading, setNoshowUploading] = useState(false);

  // 현장에서 카카오톡·내비에 붙여넣을 일이 잦아서, 길게 누르지 않고 한 번 탭으로 복사되게 한다.
  const copyToClipboard = async (text: string | undefined | null, label: string) => {
    if (!text) return;
    await Clipboard.setStringAsync(text);
    Alert.alert('복사됨', `${label}를 복사했습니다.
${text}`);
  };

  const captureNoshowShot = async (label: string) => {
    const cam = await ImagePicker.requestCameraPermissionsAsync();
    if (cam.status !== 'granted') {
      Alert.alert('권한 필요', '카메라 권한을 허용해주세요.');
      return;
    }
    const shot = await ImagePicker.launchCameraAsync({ quality: 0.5 });
    if (shot.canceled || !shot.assets?.[0]) return;

    // 위치는 못 잡을 수 있다(지하주차장 등). 그래도 사진은 남긴다 — 서버가 "판정 불가"로
    // 표시하고 관리자가 보고 판단한다.
    let lat: number | null = null;
    let lng: number | null = null;
    try {
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      lat = loc.coords.latitude;
      lng = loc.coords.longitude;
    } catch { /* 위치 실패는 무시 */ }

    setNoshowShots(prev => [...prev, { uri: shot.assets[0].uri, takenAt: new Date().toISOString(), lat, lng }]);
  };

  // 취소 전송 직전에 S3로 올린다(진단 사진과 같은 업로드 경로 재사용)
  const uploadNoshowShots = async (): Promise<{ url: string; takenAt: string; lat: number | null; lng: number | null }[]> => {
    const out: { url: string; takenAt: string; lat: number | null; lng: number | null }[] = [];
    for (const shot of noshowShots) {
      const form = new FormData();
      // @ts-ignore
      form.append('file', { uri: shot.uri, name: `noshow_${Date.now()}.jpg`, type: 'image/jpeg' });
      form.append('requestId', String(cancelItem?.id ?? ''));
      form.append('category', 'noshow_proof');
      form.append('carNumber', String(cancelItem?.carNumber ?? '미등록'));
      const res = await fetch(`${API_BASE_URL}/external/inspection/upload`, { method: 'POST', body: form });
      if (!res.ok) throw new Error('업로드 실패');
      const data = await res.json();
      out.push({ url: data.url, takenAt: shot.takenAt, lat: shot.lat, lng: shot.lng });
    }
    return out;
  };
  const [cancelling, setCancelling] = useState(false);

  const newDateTime = selectedDate && selectedTime ? `${selectedDate} ${selectedTime}` : '';

  // 근무시간(스케줄) 안이라도 원거리 이동 등으로 잠깐 자동배정·신규접수 알림에서 빠지고 싶을 때 끄는 스위치
  const handleToggleActive = useCallback(async () => {
    if (!currentDriverId || togglingActive) return;
    const next = !isActiveOn;
    setTogglingActive(true);
    try {
      await axios.patch(`${API_BASE_URL}/drivers/${currentDriverId}/active-status`, { isActive: next });
      setIsActiveOn(next);

      // 위치는 2분 간격 타이머로만 갱신돼서, 활동정지로 오래 있다가 다시 켜면 그 사이 위치가
      // 묵어있을 수 있음 — 활동중으로 켤 때는 즉시 한 번 현재 위치를 갱신해준다.
      if (next) {
        try {
          const { status: perm } = await Location.getForegroundPermissionsAsync();
          if (perm === 'granted') {
            const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
            await axios.patch(`${API_BASE_URL}/drivers/${currentDriverId}/location`, {
              lat: loc.coords.latitude,
              lng: loc.coords.longitude,
            });
          }
        } catch (locErr) {
          console.log('[활동중 전환] 위치 즉시갱신 실패', locErr);
        }
      }
    } catch (e) {
      Alert.alert('오류', '활동 상태 변경에 실패했습니다.');
    } finally {
      setTogglingActive(false);
    }
  }, [currentDriverId, isActiveOn, togglingActive]);

  useEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginRight: 4 }}>
            <Switch
              value={isActiveOn}
              onValueChange={handleToggleActive}
              disabled={togglingActive}
              trackColor={{ false: '#767577', true: '#22c55e' }}
              thumbColor="#fff"
              style={{ transform: [{ scaleX: 0.8 }, { scaleY: 0.8 }] }}
            />
            <Text style={{ color: '#fff', fontSize: 11, fontWeight: '600', marginLeft: 2 }}>
              {isActiveOn ? '활동중' : '활동중지'}
            </Text>
          </View>
          <TouchableOpacity onPress={openDrawer} style={{ paddingHorizontal: 12, paddingVertical: 6 }}>
            <Ionicons name="ellipsis-vertical" size={22} color="#fff" />
          </TouchableOpacity>
        </View>
      ),
    });
  }, [navigation, openDrawer, isActiveOn, togglingActive, handleToggleActive]);

  useEffect(() => {
    const getMyInfo = async () => {
      const id = await AsyncStorage.getItem('driverId');
      const name = await AsyncStorage.getItem('driverName');
      setCurrentDriverId(id);
      setCurrentDriverName(name);
    };
    getMyInfo();
  }, []);

  useEffect(() => {
    if (!currentDriverId) return;
    axios.get(`${API_BASE_URL}/drivers/${currentDriverId}`)
      .then(res => {
        if (typeof res.data?.isActive === 'boolean') setIsActiveOn(res.data.isActive);
        setIsAgentTier(res.data?.tier === 'agent');
        setDriverTier(res.data?.tier === 'certified' || res.data?.tier === 'agent' ? res.data.tier : 'general');
        setCanHandleOutsourced(!!res.data?.canHandleOutsourced);
        setMyCarNumber((res.data?.carNumber || '').trim());
      })
      .catch(() => {});
  }, [currentDriverId]);

  useEffect(() => {
    if (!Notifications || !currentDriverId) return;

    const registerPushToken = async () => {
      try {
        const { status: existing } = await Notifications!.getPermissionsAsync();
        let finalStatus = existing;
        if (existing !== 'granted') {
          const { status } = await Notifications!.requestPermissionsAsync();
          finalStatus = status;
        }
        if (finalStatus !== 'granted') return;

        const tokenData = await Notifications!.getDevicePushTokenAsync();
        await axios.patch(`${API_BASE_URL}/drivers/${currentDriverId}/push-token`, { pushToken: tokenData.data });
      } catch (e) {
        console.error('[FCM] 토큰 등록 실패:', e);
      }
    };

    registerPushToken();

    let sub: { remove: () => void } | null = null;
    try {
      sub = Notifications?.addNotificationResponseReceivedListener(() => setActiveTab('upcoming')) ?? null;
    } catch (_e) {}

    return () => { try { sub?.remove(); } catch (_e) {} };
  }, [currentDriverId]);

  // 자동배정 알림톡을 놓칠 수 있어서 추가한 "확인 여부" 표시(대시보드 "배정 진단사" 컬럼) —
  // 진단사가 실제로 이 건에 반응했다고 볼 수 있는 행동(연락하기/시간 변경) 시점에 기록한다.
  const markDriverSeen = useCallback((item: DiagnosisItem | null) => {
    if (!item) return;
    axios.patch(`${API_BASE_URL}/external/request/${item.id}/mark-seen`, {
      driverId: currentDriverId || undefined,
    }).catch(() => {});
  }, [currentDriverId]);

  // 확정문자를 고객/딜러 중 아무 쪽으로든 보내면 "진단 시작" 게이트가 풀리고, 대시보드
  // "진단사 확인" 표시도 같이 갱신되게 — 로컬 상태도 바로 갱신해서 새로고침 없이 반영.
  const markConfirmMessageSent = useCallback((item: DiagnosisItem | null, target: 'customer' | 'dealer') => {
    if (!item) return;
    const sentAt = new Date().toISOString();
    setAllData(prev => prev.map(d => String(d.id) === String(item.id) ? { ...d, confirmMessageSentAt: sentAt, confirmMessageSentTo: target } : d));
    axios.patch(`${API_BASE_URL}/external/request/${item.id}/confirm-message-sent`, { target }).catch(() => {});
  }, []);

  // "확정문자"용 — "2026-08-17 14:00"/"2026-08-17T14:00" 둘 다 받아서 "8월 17일 (월) 14:00"로.
  const formatConfirmSchedule = (dt?: string | null): string => {
    if (!dt) return '';
    const [datePart, timePart] = dt.replace('T', ' ').split(' ');
    const [y, m, d] = (datePart || '').split('-').map(Number);
    if (!y || !m || !d) return dt;
    const dayLabel = DAY_KO[new Date(y, m - 1, d).getDay()];
    return `${m}월 ${d}일 (${dayLabel}) ${timePart || ''}`.trim();
  };

  const handleContact = async (type: 'tel' | 'sms' | 'confirm' | 'copy', target: 'dealer' | 'customer' = 'dealer', overrideItem?: DiagnosisItem) => {
    const contactItem = overrideItem ?? selectedItem;
    const rawContact = target === 'customer' ? contactItem?.customerContact : contactItem?.contact;
    if (!rawContact) {
      Alert.alert('오류', target === 'customer' ? '차주 연락처가 없습니다. 고객번호 수정에서 먼저 입력해주세요.' : '연락처 정보가 없습니다.');
      return;
    }
    if (type === 'copy') {
      await Clipboard.setStringAsync(rawContact);
      setContactModalVisible(false);
      return;
    }
    const phone = rawContact.replace(/[^0-9]/g, '');
    let url = type === 'tel' ? `tel:${phone}` : `sms:${phone}`;
    if (type === 'confirm') {
      const schedule = formatConfirmSchedule(contactItem?.preferredDateTime);
      const addressLine = `${contactItem?.address ?? ''}${contactItem?.detailAddress ? ` ${contactItem.detailAddress}` : ''}`;
      const message = [
        `안녕하세요. 카비어 진단평가사 ${currentDriverName}입니다.`,
        `검차서비스를 신청해 주셔서 감사합니다.`,
        ``,
        `[진단 일정]`,
        `일정 : ${schedule}`,
        `주소 : ${addressLine}`,
        // 차주에게만 넣는다 — 아파트·사업장 출입등록을 하는 쪽이 차주라서, 딜러에게는
        // 알려줘도 쓸 데가 없다. 차량번호를 아직 등록 안 한 진단사면 줄 자체를 뺀다
        // ("미등록"이라고 적힌 문자가 고객에게 나가면 안 됨 — 앱 "내 스케줄"에서 등록).
        ...(target === 'customer' && myCarNumber
          ? [`진단사 차량번호 : ${myCarNumber} (출입등록 필요시 등록 부탁드립니다)`]
          : []),
        ``,
        `[준비해 주세요]`,
        `1. 자동차 등록증 원본을 챙겨주세요.`,
        `2. 주차 2칸 정도의 공간을 확보해 주세요.`,
        `3. 트렁크 등 차량에 있는 짐을 미리 치워주시면 더 빠르게 진단할 수 있어요.`,
        `4. 미리 세차를 해주시면 사진이 잘 나와 판매 확률이 올라갈 수 있어요.`,
        ``,
        `진단 당일 뵙겠습니다.`,
        `감사합니다.`,
      ].join('\n');
      url += `${Platform.OS === 'ios' ? '&' : '?'}body=${encodeURIComponent(message)}`;
    }
    setContactModalVisible(false);
    if (type === 'tel' || type === 'confirm') markDriverSeen(contactItem);
    if (type === 'confirm') markConfirmMessageSent(contactItem, target);
    try { await Linking.openURL(url); } catch { Alert.alert('오류', '연결할 수 없습니다.'); }
  };

  const handleLaunchMap = async (app: 'kakao' | 'naver' | 'tmap') => {
    if (!selectedItem) return;
    const encoded = encodeURIComponent(selectedItem.address);
    const url = app === 'kakao'
      ? `kakaomap://search?q=${encoded}`
      : app === 'naver'
        ? `nmap://search?query=${encoded}`
        : `tmap://search?name=${encoded}`;
    setNavModalVisible(false);
    try { await Linking.openURL(url); } catch { Alert.alert('앱 미설치', '해당 지도 앱이 설치되어 있지 않습니다.'); }
  };

  // 탭별 필터링을 여기서 하지 않고 원본을 그대로 저장한다 — activeTab을 이 함수의
  // 의존성에 넣으면(예전 방식) 탭을 바꿀 때마다 fetchData의 참조가 바뀌어서 아래
  // useFocusEffect가 다시 실행되고, 그 네트워크 왕복이 끝나기 전까지 화면엔 방금 전
  // 탭(또는 그 이전에 마지막으로 받아온) 데이터가 잠깐 그대로 남아있었다 — 이게 탭
  // 전환 시 화면이 깜빡이거나, 이미 처리한 예약요청 건이 잠깐 다시 보이던 원인이었다.
  // 이제 탭 전환은 fetch 없이 아래 tabFilteredData에서 즉시(로컬) 계산된다.
  const fetchData = useCallback(async () => {
    if (!currentDriverId) return;
    setLoading(true);
    try {
      // 자체 신청(source가 "self-"로 시작) 건은 백엔드가 기본적으로 목록에서 아예 걸러서
      // 응답에 포함시키지 않는다 — 외주 처리 가능(canHandleOutsourced)한 진단사만
      // includeSelf=true로 요청해서 받아온다(카드에 "외주물건" 배지를 붙여 구분).
      const response = await axios.get(`${API_BASE_URL}/external/request/list`, {
        params: canHandleOutsourced ? { includeSelf: true } : undefined,
      });
      const fetched: DiagnosisItem[] = Array.isArray(response.data) ? response.data : response.data.data;
      if (!fetched) return;
      setAllData(fetched.filter(item => !item.source?.startsWith('self-') || canHandleOutsourced));

      // "예약 요청" 탭 뱃지용 카운트 — 지금 보고 있는 탭이 뭐든 상관없이 항상 최신으로 유지
      const canSeeRoundingForBadge = driverTier === 'certified' || driverTier === 'agent';
      const requestTabCount = fetched.filter(item => {
        if (item.source?.startsWith('self-') && !canHandleOutsourced) return false;
        return (item.status === 'PENDING' && item.depositConfirmed !== false) || (item.roundingRequested && canSeeRoundingForBadge);
      }).length;
      setRequestCount(requestTabCount);
    } catch (error) { console.error(error); }
    finally { setLoading(false); setRefreshing(false); }
  }, [currentDriverId, driverTier, canHandleOutsourced]);

  useEffect(() => {
    if (!Notifications || !currentDriverId) return;
    // 신규 접수 브로드캐스트 등 푸시가 도착하면 화면을 보고 있어도(탭 안 해도) 즉시
    // 목록을 새로고침 — 예전엔 새 건이 와도 진단사가 직접 당겨서 새로고침해야만 보여서,
    // 선착순 "내담당 확정" 경쟁에서 화면을 안 보고 있으면 무조건 불리했음.
    let receivedSub: { remove: () => void } | null = null;
    try {
      receivedSub = Notifications.addNotificationReceivedListener(() => fetchData()) ?? null;
    } catch (_e) {}
    return () => { try { receivedSub?.remove(); } catch (_e) {} };
  }, [currentDriverId, fetchData]);

  // 푸시만으로는 부족하다 — 알림 권한을 껐거나, 자동배정으로 나간 건이라 브로드캐스트
  // 대상이 아니었거나, 위치가 오래돼 푸시 대상에서 빠진 경우엔 아무 신호도 안 온다.
  // 그래서 화면을 열어둔 동안엔 12초마다 "대기건 지문"만 확인하고(수십 바이트), 값이
  // 바뀐 순간에만 무거운 목록 조회를 돌린다 — 현장 데이터 사용량을 늘리지 않으면서
  // 새 접수가 새로고침 없이 바로 뜨게 하는 방법.
  const pulseRef = useRef<string | null>(null);
  const screenFocused = useIsFocused();
  useEffect(() => {
    if (!currentDriverId || !screenFocused) return;
    let stopped = false;

    const checkPulse = async () => {
      if (stopped || AppState.currentState !== 'active') return;
      try {
        const res = await axios.get(`${API_BASE_URL}/external/request/request-pulse`, { timeout: 8000 });
        const sig = `${res.data?.count}|${res.data?.maxId}|${res.data?.maxUpdatedAt}`;
        if (pulseRef.current !== null && pulseRef.current !== sig) fetchData();
        pulseRef.current = sig;
      } catch (_e) { /* 폴링 실패는 조용히 넘김 — 다음 주기에 다시 시도 */ }
    };

    checkPulse();
    const timer = setInterval(checkPulse, 12000);
    return () => { stopped = true; clearInterval(timer); };
  }, [currentDriverId, screenFocused, fetchData]);

  // activeTab에 맞는 상태 필터 + 정렬 — 서버 재조회 없이 즉시 계산되므로 탭 전환이 순간적이다.
  const tabFilteredData = useMemo(() => {
    const canSeeRounding = driverTier === 'certified' || driverTier === 'agent';
    const result = allData.filter(item => {
      const isMy = String(item.assignedDriverId) === String(currentDriverId) || item.assignedDriverName === currentDriverName;
      // 에이전트가 다른 진단사에게 지정 배정한 건은, 배정한 본인도 완료된 예약 탭에서 리포트를 확인/수정할 수 있어야 함
      const isAgentAssignedByMe = String(item.assignedByAgentId) === String(currentDriverId);
      // 계좌이체 입금 미확인 건(depositConfirmed === false)은 관리자가 확인하기 전까지
      // "예약 요청" 탭에서 숨김 — 아직 진단사가 볼 필요 없는 건임
      if (activeTab === 'request') return (item.status === 'PENDING' && item.depositConfirmed !== false) || (item.roundingRequested && canSeeRounding);
      if (activeTab === 'upcoming') return (item.status === 'CONFIRMED' || item.status === 'ASSIGNED') && isMy;
      return item.status === 'COMPLETED' && (isMy || isAgentAssignedByMe);
    });
    // 방문 예정시간이 이른 순으로 정렬 (기존엔 서버 응답 순서 그대로라 최신 접수순으로 보였음)
    // preferredDateTime 구분자가 소스마다 다를 수 있어("YYYY-MM-DD HH:mm" vs "YYYY-MM-DDTHH:mm") 비교 전에 통일
    // 완료된 예약은 반대로 최근에 방문한 건이 위로 오도록 내림차순 정렬
    const normalizeDt = (dt: string) => (dt || '').replace('T', ' ');
    return [...result].sort((a, b) => {
      const diff = normalizeDt(a.preferredDateTime).localeCompare(normalizeDt(b.preferredDateTime));
      return activeTab === 'completed' ? -diff : diff;
    });
  }, [allData, activeTab, currentDriverId, currentDriverName, driverTier]);

  const upcomingDates = useMemo(() => {
    if (activeTab !== 'upcoming') return [];
    const dates = tabFilteredData
      .map(item => (item.preferredDateTime || '').substring(0, 10))
      .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d));
    return [...new Set(dates)].sort();
  }, [tabFilteredData, activeTab]);

  const filteredData = useMemo(() => {
    let result = tabFilteredData;
    if (activeTab === 'upcoming' && filterDate !== 'all') {
      result = result.filter(item => (item.preferredDateTime || '').startsWith(filterDate));
    }
    // 차량번호로 검색 — "123두1588"처럼 앞부분을 몰라도 "1588"만 쳐도 찾을 수 있게 부분일치
    const query = searchQuery.trim().toLowerCase();
    if (query) {
      result = result.filter(item => (item.carNumber || '').toLowerCase().includes(query));
    }
    return result;
  }, [tabFilteredData, activeTab, filterDate, searchQuery]);

  const openTimeChange = (item: DiagnosisItem) => {
    setTimeChangeItem(item);
    const dt = item.preferredDateTime || '';
    const parts = dt.split(' ');
    const today = toYMD(new Date());
    setSelectedDate(parts[0]?.match(/^\d{4}-\d{2}-\d{2}$/) ? parts[0] : today);
    setSelectedTime(parts[1] || '');
  };

  const handleTimeChange = async () => {
    if (!timeChangeItem || !newDateTime) {
      Alert.alert('알림', '날짜와 시간을 모두 선택해주세요.');
      return;
    }
    setTimeChanging(true);
    try {
      await axios.patch(`${API_BASE_URL}/external/request/${timeChangeItem.id}/status`, {
        preferredDateTime: newDateTime,
      });
      markDriverSeen(timeChangeItem);
      Alert.alert('변경 완료', '예약 시간이 변경되었습니다.');
      setTimeChangeItem(null);
      fetchData();
    } catch { Alert.alert('오류', '시간 변경에 실패했습니다.'); }
    finally { setTimeChanging(false); }
  };

  const handleClaim = async (requestId: number) => {
    try {
      await axios.patch(`${API_BASE_URL}/external/request/${requestId}/status`, {
        status: 'CONFIRMED',
        assignedDriverId: currentDriverId,
        assignedDriverName: currentDriverName || '진단사',
      });
      Alert.alert('확정 완료', '내 예약 목록으로 이동합니다.');
      setActiveTab('upcoming');
      fetchData();
    } catch (e: any) {
      // 선착순 경합에서 진 경우(409) — 서버가 "이미 OOO 평가사님이 먼저 확정한 건입니다"를
      // 내려준다. 예전엔 나중에 누른 쪽이 앞사람 배정을 그대로 덮어써서 앞사람의 "다가오는
      // 예약"에서 건이 사라졌는데, 이제 서버가 원자적으로 막고 진 쪽에 이 안내가 뜬다.
      if (e?.response?.status === 409) {
        Alert.alert('확정 불가', e?.response?.data?.message || '이미 다른 평가사님이 먼저 확정한 건입니다.');
        fetchData();
        return;
      }
      Alert.alert('오류', '확정 실패');
    }
  };

  const openAgentAssign = async (item: DiagnosisItem) => {
    setAgentAssignItem(item);
    try {
      const res = await axios.get(`${API_BASE_URL}/drivers`);
      const list = Array.isArray(res.data) ? res.data : [];
      setAgentDriverList(
        list
          .filter((d: any) => d.status === 'APPROVED' && String(d.id) !== String(currentDriverId))
          .map((d: any) => ({ id: d.id, name: d.name })),
      );
    } catch { setAgentDriverList([]); }
  };

  const handleAgentAssign = async (targetDriverId: number, targetDriverName: string) => {
    if (!agentAssignItem) return;
    setAgentAssigning(true);
    try {
      await axios.patch(`${API_BASE_URL}/external/request/${agentAssignItem.id}/agent-assign`, {
        agentDriverId: currentDriverId,
        targetDriverId: String(targetDriverId),
        targetDriverName,
      });
      Alert.alert('배정 완료', `${targetDriverName} 평가사에게 배정되었습니다.`);
      setAgentAssignItem(null);
      fetchData();
    } catch { Alert.alert('오류', '지정 배정에 실패했습니다.'); }
    finally { setAgentAssigning(false); }
  };

  const handleRequestRounding = (item: DiagnosisItem) => {
    Alert.alert('라운딩 요청', '이 건을 진단/에이전트 평가사에게 라운딩 요청할까요?', [
      { text: '취소', style: 'cancel' },
      {
        text: '요청하기',
        onPress: async () => {
          try {
            await axios.patch(`${API_BASE_URL}/external/request/${item.id}/request-rounding`, {
              driverId: currentDriverId,
            });
            Alert.alert('요청 완료', '라운딩 요청을 보냈습니다.');
            fetchData();
          } catch { Alert.alert('오류', '라운딩 요청에 실패했습니다.'); }
        },
      },
    ]);
  };

  // 같은 장소에 차가 한 대 더 있을 때 평가사가 현장에서 붙인다. 서버가 원본 건의
  // 방문지·일시·발주사·딜러를 복사해 같은 묶음으로 만들어주므로 차량번호만 받으면 된다.
  const handleAddBundleVehicle = async () => {
    const item = bundleAddItem;
    const carNumber = bundleCarNumber.trim();
    if (!item || !carNumber) { Alert.alert('알림', '차량번호를 입력해주세요.'); return; }
    setBundleSaving(true);
    try {
      await axios.post(`${API_BASE_URL}/external/request/${item.id}/bundle-vehicle`, {
        driverId: currentDriverId,
        carNumber,
      });
      setBundleAddItem(null);
      setBundleCarNumber('');
      Alert.alert('추가 완료', `${carNumber} 건이 같은 일정에 추가되었습니다.`);
      fetchData();
    } catch (e) {
      // 중복 차량번호(409)·담당자 아님(403)은 서버가 이유를 문장으로 주므로 그대로 보여준다
      const msg = axios.isAxiosError(e)
        ? (e.response?.data as { message?: string })?.message ?? '차량 추가에 실패했습니다.'
        : '차량 추가에 실패했습니다.';
      Alert.alert('오류', msg);
    } finally {
      setBundleSaving(false);
    }
  };

  const handleAcceptRounding = async (item: DiagnosisItem) => {
    setRoundingSaving(true);
    try {
      await axios.patch(`${API_BASE_URL}/external/request/${item.id}/accept-rounding`, {
        driverId: currentDriverId,
        driverName: currentDriverName || '진단사',
      });
      Alert.alert('수락 완료', '내 예약 목록으로 이동합니다.');
      setActiveTab('upcoming');
      fetchData();
    } catch { Alert.alert('오류', '라운딩 수락에 실패했습니다.'); }
    finally { setRoundingSaving(false); }
  };

  const openContactEdit = (item: DiagnosisItem) => {
    setContactEditItem(item);
    setContactEditValue(item.customerContact || '');
  };

  const handleContactSave = async () => {
    if (!contactEditItem) return;
    // 키보드가 열린 채로 모달을 바로 닫으면 키보드 닫힘 애니메이션과 모달 닫힘
    // 애니메이션이 동시에 겹치면서 화면이 깜빡이는 것처럼 보임 — 먼저 닫아둔다
    Keyboard.dismiss();
    setContactSaving(true);
    try {
      await axios.patch(`${API_BASE_URL}/external/request/${contactEditItem.id}/status`, {
        customerContact: contactEditValue.trim() || null,
      });
      setContactEditItem(null);
      fetchData();
    } catch { Alert.alert('오류', '고객 연락처 저장에 실패했습니다.'); }
    finally { setContactSaving(false); }
  };

  const openRequestInfo = (item: DiagnosisItem) => {
    setRequestInfoItem(item);
  };

  const openMemoEdit = (item: DiagnosisItem) => {
    setMemoEditItem(item);
    setMemoEditValue(item.driverMemo || '');
  };

  const handleMemoSave = async () => {
    if (!memoEditItem) return;
    // 키보드가 열린 채로 모달을 바로 닫으면 키보드 닫힘 애니메이션과 모달 닫힘
    // 애니메이션이 동시에 겹치면서 화면이 깜빡이는 것처럼 보임 — 먼저 닫아둔다
    Keyboard.dismiss();
    setMemoSaving(true);
    try {
      await axios.patch(`${API_BASE_URL}/external/request/${memoEditItem.id}/status`, {
        driverMemo: memoEditValue.trim() || null,
      });
      setMemoEditItem(null);
      fetchData();
    } catch { Alert.alert('오류', '메모 저장에 실패했습니다.'); }
    finally { setMemoSaving(false); }
  };

  const handleCancel = async () => {
    if (!cancelItem || !cancelReason) return;
    if (cancelReason === '판매자 노쇼' && noshowShots.length < 2) {
      Alert.alert('사진 필요', '헛걸음 보상 확인을 위해 현장 사진 2장을 촬영해주세요.');
      return;
    }
    setCancelling(true);
    try {
      let noshowProof: { url: string; takenAt: string; lat: number | null; lng: number | null }[] | undefined;
      if (cancelReason === '판매자 노쇼') {
        setNoshowUploading(true);
        try {
          noshowProof = await uploadNoshowShots();
        } catch {
          Alert.alert('오류', '사진 업로드에 실패했습니다. 통신 상태를 확인하고 다시 시도해주세요.');
          return;
        } finally {
          setNoshowUploading(false);
        }
      }
      await axios.patch(`${API_BASE_URL}/external/request/${cancelItem.id}/status`, {
        status: 'CANCELLED',
        cancelReason,
        cancelledByDriver: true,
        noshowProof,
        // 판매자가 새 시간을 요청한 경우에만 보낸다 — 서버가 이 시간으로 예약을 옮기고
        // 그 시간 기준으로 페널티 여부를 판정한다.
        requestedDateTime: cancelNewDate && cancelNewTime ? `${cancelNewDate} ${cancelNewTime}` : undefined,
      });
      Alert.alert('취소 완료', '예약이 취소되었습니다.');
      setCancelItem(null);
      setCancelReason('');
      setCancelNewDate('');
      setCancelNewTime('');
      setNoshowShots([]);
      fetchData();
    } catch { Alert.alert('오류', '예약 취소에 실패했습니다.'); }
    finally { setCancelling(false); }
  };

  const handleOpenKakaoMap = useCallback(() => {
    if (filteredData.length === 0) return;
    const items = filteredData.map(item => ({
      address: item.address,
      title: `${item.carModel || ''} ${item.carNumber}`.trim() || '예약',
      dateTime: item.preferredDateTime || '',
    }));
    router.push({ pathname: '/KakaoMapScreen', params: { items: JSON.stringify(items) } } as any);
  }, [filteredData, router]);

  // 앱을 이미 켜놓고 사용 중인 도중에 관리자가 거절/삭제 처리해도 세션이 안 끊기는 문제 방지 —
  // 탭 포커스마다 승인 상태를 재확인해서, 더 이상 APPROVED가 아니면 즉시 로그아웃시킨다.
  const checkStillApproved = useCallback(async () => {
    if (!currentDriverId) return;
    try {
      const res = await axios.get(`${API_BASE_URL}/drivers/${currentDriverId}`);
      const driver = res.data;
      if (driver?.status && driver.status !== 'APPROVED') {
        await AsyncStorage.multiRemove(['driverId', 'driverUsername', 'driverName']);
        Alert.alert(
          '알림',
          driver.status === 'REJECTED'
            ? '가입 신청이 거절되었습니다. 사유는 고객센터로 문의주세요.'
            : '계정 상태가 변경되었습니다. 다시 로그인해주세요.',
          [{ text: '확인', onPress: () => router.replace('/(auth)' as any) }],
        );
      }
    } catch { /* 조회 실패는 무시 — fetchData 쪽에서 별도로 처리됨 */ }
  }, [currentDriverId, router]);

  // 관리자 대시보드에서 예약 정보를 수정한 뒤 앱으로 돌아와도 최신 값이 보이도록,
  // 마운트 시뿐 아니라 이 탭이 다시 포커스될 때마다(백그라운드 복귀, 다른 화면에서 뒤로가기 등) 재조회
  useFocusEffect(useCallback(() => { fetchData(); checkStillApproved(); }, [fetchData, checkStillApproved]));

  useEffect(() => {
    if (activeTab !== 'completed' || !currentDriverId) return;
    axios.get(`${API_BASE_URL}/reviews/driver/${currentDriverId}/today`)
      .then(res => {
        const reviews: { bookingId: number; rating: number }[] = res.data?.reviews || [];
        const map: Record<string, number> = {};
        reviews.forEach(r => { map[String(r.bookingId)] = r.rating; });
        setRatingMap(map);
      })
      .catch(() => {});
  }, [activeTab, currentDriverId]);

  const renderButtons = (item: DiagnosisItem) => {
    if (activeTab === 'request') {
      if (item.status !== 'PENDING' && item.roundingRequested) {
        return (
          <TouchableOpacity
            style={[styles.mainBtn, { backgroundColor: theme.accent }]}
            disabled={roundingSaving}
            onPress={() => handleAcceptRounding(item)}
          >
            <Text style={{ color: '#fff', fontWeight: 'bold' }}>라운딩 수락하기</Text>
          </TouchableOpacity>
        );
      }
      return (
        <View style={{ gap: 8 }}>
          <TouchableOpacity style={[styles.mainBtn, { backgroundColor: theme.accent }]} onPress={() => handleClaim(Number(item.id))}>
            <Text style={{ color: '#fff', fontWeight: 'bold' }}>내 담당으로 확정하기</Text>
          </TouchableOpacity>
          {isAgentTier && (
            <TouchableOpacity style={[styles.mainBtn, { backgroundColor: theme.buttonSub }]} onPress={() => openAgentAssign(item)}>
              <Text style={{ color: theme.textMain, fontWeight: 'bold' }}>평가사 지정 배정</Text>
            </TouchableOpacity>
          )}
        </View>
      );
    }
    if (activeTab === 'upcoming') {
      return (
        <View style={styles.btnGroup}>
          <TouchableOpacity style={[styles.subCardBtn, { backgroundColor: theme.buttonSub }]} onPress={() => { setSelectedItem(item); setContactModalVisible(true); }}>
            <Text style={{ color: theme.textMain, fontWeight: 'bold' }}>연락하기</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.subCardBtn, { backgroundColor: theme.buttonSub }]} onPress={() => { setSelectedItem(item); setNavModalVisible(true); }}>
            <Text style={{ color: theme.textMain, fontWeight: 'bold' }}>길 찾기</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.subCardBtn, { backgroundColor: isDark ? '#fff' : '#2c313c', opacity: item.confirmMessageSentAt ? 1 : 0.4 }]}
            onPress={() => {
              if (!item.confirmMessageSentAt) {
                handleContact('confirm', item.customerContact ? 'customer' : 'dealer', item);
                return;
              }
              router.push({ pathname: '/CarEvaluationSheet', params: { requestId: item.id, carNumber: item.carNumber, carModel: item.carModel || '', serviceType: item.serviceType || '', isExportBooking: item.isExportBooking ? '1' : '', listingUrl: item.listingUrl || '', carSpecManufacturer: item.carSpecManufacturer || '', carSpecModel: item.carSpecModel || '', carSpecBadge: item.carSpecBadge || '' } });
            }}
          >
            <Text style={{ color: isDark ? '#000' : '#fff', fontWeight: 'bold' }}>진단 시작</Text>
          </TouchableOpacity>
        </View>
      );
    }
    // firstCompletedAt은 최초 진단완료 후 재저장해도 안 바뀌는 고정 기준점 —
    // completedAt/updatedAt을 쓰면 수정할 때마다 2시간이 계속 늘어나버림.
    // (firstCompletedAt이 없는 과거 데이터는 기존 방식으로 폴백)
    const completedTime = item.firstCompletedAt || item.completedAt || item.updatedAt;
    const isAgentAssignedByMe = String(item.assignedByAgentId) === String(currentDriverId);
    // 에이전트가 지정 배정한 건의 리포트는 시간 제한 없이 수정 가능
    const canEdit = isAgentAssignedByMe || (completedTime ? Date.now() - new Date(completedTime).getTime() < 2 * 60 * 60 * 1000 : false);
    const itemRating = ratingMap[String(item.id)];
    return (
      <View style={{ gap: 8 }}>
        {itemRating !== undefined && (
          <View style={[styles.ratingBadge, { backgroundColor: isDark ? '#1a2a1a' : '#f0fdf4' }]}>
            <Text style={{ fontSize: 14 }}>{'★'.repeat(itemRating)}{'☆'.repeat(5 - itemRating)}</Text>
            <Text style={{ color: '#16a34a', fontSize: 13, fontWeight: '600', marginLeft: 6 }}>{itemRating}점 리뷰 받음</Text>
          </View>
        )}
        <View style={styles.btnGroup}>
          <TouchableOpacity
            style={[styles.subBtn, { flex: canEdit ? 1 : undefined, width: canEdit ? undefined : '100%', backgroundColor: theme.buttonSub }]}
            onPress={() => router.push({ pathname: '/CarEvaluationSheet', params: { requestId: item.id, carNumber: item.carNumber, carModel: item.carModel || '', serviceType: item.serviceType || '', mode: 'view', isExportBooking: item.isExportBooking ? '1' : '', listingUrl: item.listingUrl || '', carSpecManufacturer: item.carSpecManufacturer || '', carSpecModel: item.carSpecModel || '', carSpecBadge: item.carSpecBadge || '' } })}
          >
            <Text style={[styles.subBtnText, { color: theme.textSub }]}>진단 내역 보기</Text>
          </TouchableOpacity>
          {canEdit && (
            <TouchableOpacity
              style={[styles.subBtn, { flex: 1, backgroundColor: theme.accent }]}
              onPress={() => router.push({ pathname: '/CarEvaluationSheet', params: { requestId: item.id, carNumber: item.carNumber, carModel: item.carModel || '', serviceType: item.serviceType || '', mode: 'edit', isExportBooking: item.isExportBooking ? '1' : '', listingUrl: item.listingUrl || '', carSpecManufacturer: item.carSpecManufacturer || '', carSpecModel: item.carSpecModel || '', carSpecBadge: item.carSpecBadge || '' } })}
            >
              <Text style={[styles.subBtnText, { color: '#fff' }]}>수정하기</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.tabBar }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <View style={[styles.container, { backgroundColor: theme.background }]}>

        <Modal visible={menuVisible} transparent animationType="none" onRequestClose={closeDrawer}>
          <Pressable style={styles.drawerOverlay} onPress={closeDrawer}>
            <Animated.View style={[styles.drawer, { backgroundColor: theme.card, paddingTop: insets.top, transform: [{ translateX: drawerAnim }] }]}>
              <Pressable>
                <View style={[styles.drawerHeader, { borderBottomColor: theme.border }]}>
                  <Text style={[styles.drawerTitle, { color: theme.textMain }]}>더보기</Text>
                  <TouchableOpacity onPress={closeDrawer} style={{ padding: 4 }}>
                    <Ionicons name="close" size={22} color={theme.textSub} />
                  </TouchableOpacity>
                </View>
                <TouchableOpacity
                  style={[styles.drawerItem, { borderBottomColor: theme.border }]}
                  onPress={() => { closeDrawer(); setTimeout(() => router.push('/my-schedule' as any), 250); }}
                >
                  <View style={[styles.drawerItemIcon, { backgroundColor: isDark ? '#1e1a2e' : '#f3f0ff' }]}>
                    <Ionicons name="calendar-outline" size={20} color={theme.accent} />
                  </View>
                  <Text style={[styles.drawerItemText, { color: theme.textMain }]}>내 스케줄</Text>
                  <Ionicons name="chevron-forward" size={16} color={theme.textSub} />
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.drawerItem, { borderBottomColor: theme.border }]}
                  onPress={() => { closeDrawer(); setTimeout(() => router.push('/settlement-history' as any), 250); }}
                >
                  <View style={[styles.drawerItemIcon, { backgroundColor: isDark ? '#1e2e29' : '#f0fdf9' }]}>
                    <Ionicons name="receipt-outline" size={20} color={theme.accent} />
                  </View>
                  <Text style={[styles.drawerItemText, { color: theme.textMain }]}>정산 내역</Text>
                  <Ionicons name="chevron-forward" size={16} color={theme.textSub} />
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.drawerItem, { borderBottomColor: theme.border }]}
                  onPress={() => { closeDrawer(); setTimeout(() => router.push('/PaintMeterScreen' as any), 250); }}
                >
                  <View style={[styles.drawerItemIcon, { backgroundColor: isDark ? '#1e293b' : '#f1f5f9' }]}>
                    <Ionicons name="color-palette-outline" size={20} color={theme.accent} />
                  </View>
                  <Text style={[styles.drawerItemText, { color: theme.textMain }]}>도막측정</Text>
                  <Ionicons name="chevron-forward" size={16} color={theme.textSub} />
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.drawerItem, { borderBottomColor: theme.border }]}
                  onPress={() => {
                    closeDrawer();
                    setTimeout(() => router.push({
                      pathname: '/CarEvaluationSheet' as any,
                      params: {
                        requestId: 'practice',
                        carNumber: '연습용',
                        carModel: '연습 차량',
                        serviceType: 'EVALUATION_DELIVERY',
                        mode: 'practice',
                      },
                    }), 250);
                  }}
                >
                  <View style={[styles.drawerItemIcon, { backgroundColor: isDark ? '#1a2e1e' : '#f0fdf4' }]}>
                    <Ionicons name="flask-outline" size={20} color={theme.accent} />
                  </View>
                  <Text style={[styles.drawerItemText, { color: theme.textMain }]}>진단 테스트 해보기</Text>
                  <Ionicons name="chevron-forward" size={16} color={theme.textSub} />
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.drawerItem, { borderBottomColor: theme.border }]}
                  onPress={() => { closeDrawer(); setTimeout(() => router.push('/account-delete' as any), 250); }}
                >
                  <View style={[styles.drawerItemIcon, { backgroundColor: isDark ? '#2e1a1a' : '#fef2f2' }]}>
                    <Ionicons name="person-remove-outline" size={20} color="#e53e3e" />
                  </View>
                  <Text style={[styles.drawerItemText, { color: theme.textMain }]}>회원 탈퇴</Text>
                  <Ionicons name="chevron-forward" size={16} color={theme.textSub} />
                </TouchableOpacity>
              </Pressable>
              <View style={[styles.drawerFooter, { paddingBottom: Math.max(insets.bottom, 16) }]}>
                <Text style={[styles.drawerFooterText, { color: theme.textSub }]}>v1.4.51</Text>
              </View>
            </Animated.View>
          </Pressable>
        </Modal>

        <View style={[styles.tabBar, { backgroundColor: theme.tabBar, borderBottomColor: theme.border }]}>
          {(['upcoming', 'request', 'completed'] as const).map((tab) => (
            <TouchableOpacity
              key={tab}
              onPress={() => { setActiveTab(tab); setFilterDate('all'); setSearchQuery(''); }}
              style={[styles.tabItem, activeTab === tab && { borderBottomColor: isDark ? theme.accent : '#000', borderBottomWidth: 2 }]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Text style={[styles.tabText, { color: activeTab === tab ? theme.textMain : theme.textSub }]}>
                  {tab === 'upcoming' ? '다가오는 예약' : tab === 'request' ? '예약 요청' : '완료된 예약'}
                </Text>
                {tab === 'request' && requestCount > 0 && (
                  <View style={styles.tabBadge}>
                    <Text style={styles.tabBadgeText}>{requestCount > 99 ? '99+' : requestCount}</Text>
                  </View>
                )}
              </View>
            </TouchableOpacity>
          ))}
        </View>

        {activeTab === 'completed' && (
          <View style={[styles.searchBar, { backgroundColor: theme.card, borderBottomColor: theme.border }]}>
            <Ionicons name="search" size={18} color={theme.textSub} />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="차량번호로 검색 (예: 1588)"
              placeholderTextColor={theme.textSub}
              style={[styles.searchInput, { color: theme.textMain }]}
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity onPress={() => setSearchQuery('')}>
                <Ionicons name="close-circle" size={18} color={theme.textSub} />
              </TouchableOpacity>
            )}
          </View>
        )}

        {activeTab === 'upcoming' && upcomingDates.length > 0 && (
          <DateFilterStrip
            filterDate={filterDate}
            upcomingDates={upcomingDates}
            onSelect={setFilterDate}
            theme={theme}
          />
        )}

        <FlatList
          data={filteredData}
          contentContainerStyle={
            activeTab === 'upcoming' && filteredData.length > 0 ? { paddingBottom: 96 } : undefined
          }
          renderItem={({ item }) => (
            <View style={[styles.card, { backgroundColor: theme.card, borderBottomColor: theme.border }]}>
              {item.isUrgent && (
                <View style={styles.urgentBadge}>
                  <Text style={styles.urgentBadgeText}>🚨 긴급·당일배정</Text>
                </View>
              )}
              {item.isExportBooking && (
                <View style={styles.exportBadge}>
                  <Text style={styles.exportBadgeText}>🚢 수출건</Text>
                </View>
              )}
              {item.source?.startsWith('self-') && (
                <View style={styles.outsourcedBadge}>
                  <Text style={styles.outsourcedBadgeText}>🤝 외주물건</Text>
                </View>
              )}
              {/* 상품구분 — 수락 전에 어떤 상품인지 알 수 있게. 구분이 없는(requestType null)
                  기존 발주사 건은 지금처럼 아무 배지도 안 붙는다. */}
              {item.requestType === 'PURCHASE_ESCORT' && (
                <View style={styles.escortBadge}>
                  <Text style={styles.escortBadgeText}>🧑 구매동행</Text>
                </View>
              )}
              {item.requestType === 'REMOTE_INSPECTION' && (
                <View style={styles.remoteInspectionBadge}>
                  <Text style={styles.remoteInspectionBadgeText}>💻 비대면검차</Text>
                </View>
              )}
              {(item.bundleSize ?? 1) > 1 && (
                <View style={styles.bundleBadge}>
                  <Text style={styles.bundleBadgeText}>
                    🔗 묶음 진단 {item.bundleSize}건 · 같은 장소
                  </Text>
                </View>
              )}
              {activeTab === 'request' && item.remoteTier && (
                <View style={item.remoteTier === 'remote' ? styles.remoteBadge : styles.semiRemoteBadge}>
                  <Text style={styles.remoteBadgeText}>
                    {item.remoteTier === 'remote' ? '🏔 오지' : '🗺 준오지'}
                    {item.nearestDriverKm != null ? ` (편도 약 ${item.nearestDriverKm}km)` : ''}
                  </Text>
                </View>
              )}
              <View style={styles.cardHeader}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
                  {brandLogoUrl(item.carModel) && (
                    <Image source={{ uri: brandLogoUrl(item.carModel)! }} style={{ width: 28, height: 20 }} resizeMode="contain" />
                  )}
                  <Text style={[styles.cardTitle, { color: theme.textMain }]}>{item.carModel || '차량 정보 없음'}</Text>
                </View>
                {activeTab === 'upcoming'
                  ? <TouchableOpacity onPress={() => setMoreOptionsItem(item)} style={{ padding: 4 }}>
                      <Ionicons name="ellipsis-vertical" size={20} color={theme.textSub} />
                    </TouchableOpacity>
                  : <Text style={[styles.statusBadge, { color: theme.accent }]}>{item.status}</Text>
                }
              </View>
              <View style={styles.infoSection}>
                {!!item.adminMemo && activeTab !== 'completed' && (
                  <View style={[styles.adminMemoBox, { backgroundColor: isDark ? 'rgba(255,193,7,0.12)' : '#FFF8E1', borderColor: isDark ? 'rgba(255,193,7,0.35)' : '#FFE082' }]}>
                    <Ionicons name="megaphone-outline" size={14} color="#F5A623" />
                    <Text style={[styles.adminMemoText, { color: isDark ? '#FFD54F' : '#8A6300' }]}>{item.adminMemo}</Text>
                  </View>
                )}
                <View style={styles.infoRow}><Text style={styles.label}>딜러이름</Text><Text style={[styles.value, { color: theme.textMain }]}>{item.dealerName || '없음'}</Text></View>
                <View style={styles.infoRow}>
                  <Text style={styles.label}>차량번호</Text>
                  {activeTab === 'upcoming' ? (
                    <TouchableOpacity style={{ flex: 1 }} onPress={() => copyToClipboard(item.carNumber, '차량번호')} activeOpacity={0.6}>
                      <Text style={[styles.value, { color: theme.accent, textDecorationLine: 'underline' }]}>{item.carNumber}</Text>
                    </TouchableOpacity>
                  ) : (
                    <Text style={[styles.value, { color: theme.textMain }]}>{item.carNumber}</Text>
                  )}
                </View>
                <View style={styles.infoRow}>
                  <Text style={styles.label}>위치</Text>
                  {activeTab === 'request' ? (
                    <TouchableOpacity style={{ flex: 1 }} onPress={() => copyToClipboard(item.address, '방문주소')} activeOpacity={0.6}>
                      <Text style={[styles.value, { color: theme.accent, textDecorationLine: 'underline' }]}>{item.address}</Text>
                    </TouchableOpacity>
                  ) : (
                    <Text style={[styles.value, { color: theme.textMain }]}>{item.address}</Text>
                  )}
                </View>
                <View style={styles.infoRow}><Text style={styles.label}>시간</Text><Text style={[styles.value, { color: theme.textMain }]}>{item.preferredDateTime}</Text></View>
                {activeTab !== 'request' && (
                  <View style={styles.infoRow}>
                    <Text style={styles.label}>고객번호</Text>
                    <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}>
                      <Text
                        style={[styles.value, { color: theme.textMain }]}
                        onPress={item.customerContact ? () => Clipboard.setStringAsync(item.customerContact!) : undefined}
                      >
                        {formatPhone(item.customerContact) || '없음'}
                      </Text>
                      {activeTab === 'upcoming' && (
                        <TouchableOpacity onPress={() => openContactEdit(item)} style={{ marginLeft: 6, padding: 2 }}>
                          <Ionicons name="pencil" size={14} color={theme.textSub} />
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                )}
                {activeTab === 'upcoming' && (
                  <View style={styles.infoRow}>
                    <Text style={styles.label}>진단사메모</Text>
                    <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}>
                      <Text style={[styles.value, { color: theme.textMain }]} numberOfLines={2}>
                        {item.driverMemo || '없음'}
                      </Text>
                      <TouchableOpacity onPress={() => openMemoEdit(item)} style={{ marginLeft: 6, padding: 2 }}>
                        <Ionicons name="pencil" size={14} color={theme.textSub} />
                      </TouchableOpacity>
                    </View>
                  </View>
                )}
              </View>
              {renderButtons(item)}
            </View>
          )}
          keyExtractor={item => item.id.toString()}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchData(); }} tintColor={theme.accent} />}
          ListEmptyComponent={!loading ? (
            <View style={styles.emptyWrap}>
              <Text style={[styles.emptyText, { color: theme.textSub }]}>
                {filterDate !== 'all' ? `${formatKoreanDate(filterDate)}에 예약이 없습니다.` : '해당 예약이 없습니다.'}
              </Text>
            </View>
          ) : null}
        />

        <Modal visible={!!timeChangeItem} animationType="slide" transparent={false}>
          <View style={[styles.timeModalSafe, { backgroundColor: theme.modalBg, paddingTop: insets.top }]}>
            <View style={styles.timeModalHeader}>
              <TouchableOpacity onPress={() => setTimeChangeItem(null)} style={styles.timeModalClose}>
                <Ionicons name="close" size={26} color={theme.textMain} />
              </TouchableOpacity>
              <Text style={[styles.timeModalTitle, { color: theme.textMain }]}>예약 시간 변경</Text>
              <View style={{ width: 40 }} />
            </View>
            <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
              <View style={styles.timeModalDateHeader}>
                <Text style={[styles.timeModalDateText, { color: theme.textMain }]}>
                  {selectedDate ? formatKoreanDate(selectedDate) : '날짜를 선택해 주세요.'}
                </Text>
                <Text style={[styles.timeModalSub, { color: theme.textSub }]}>
                  {selectedDate ? '시간을 선택해 주세요.' : ''}
                </Text>
              </View>
              <DateTimePicker date={selectedDate} time={selectedTime} onDate={setSelectedDate} onTime={setSelectedTime} theme={theme} />
              <View style={{ height: 120 }} />
            </ScrollView>
            <View style={[styles.timeModalBottom, { backgroundColor: theme.modalBg, borderTopColor: theme.border, paddingBottom: Math.max(insets.bottom, 16) }]}>
              <TouchableOpacity
                style={[styles.timeConfirmBtn, { backgroundColor: newDateTime ? theme.accent : (isDark ? '#333' : '#ddd') }]}
                onPress={handleTimeChange}
                disabled={!newDateTime || timeChanging}
              >
                {timeChanging
                  ? <ActivityIndicator color="#fff" size="small" />
                  : <Text style={[styles.timeConfirmText, { color: newDateTime ? '#fff' : theme.textSub }]}>변경하기</Text>
                }
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        <Modal visible={isContactModalVisible || isNavModalVisible} transparent animationType="slide">
          <Pressable style={styles.modalOverlay} onPress={() => { setContactModalVisible(false); setNavModalVisible(false); }}>
            <View style={[styles.modalContent, { backgroundColor: theme.card }]}>
              <View style={[styles.modalHandle, { backgroundColor: isDark ? '#444' : '#ddd' }]} />
              <Text style={[styles.modalTitle, { color: theme.textMain }]}>{isContactModalVisible ? '연락하기' : '길찾기 앱 선택'}</Text>
              {isContactModalVisible ? (
                <>
                  {selectedItem?.contact && (
                    <TouchableOpacity style={styles.contactOption} onPress={() => handleContact('tel', 'dealer')}><Ionicons name="call" size={22} color={theme.accent} /><Text style={[styles.contactOptionText, { color: theme.textMain }]}>딜러에게 전화하기</Text></TouchableOpacity>
                  )}
                  {selectedItem?.customerContact && (
                    <TouchableOpacity style={styles.contactOption} onPress={() => handleContact('tel', 'customer')}><Ionicons name="call-outline" size={22} color={theme.accent} /><Text style={[styles.contactOptionText, { color: theme.textMain }]}>차주에게 전화하기</Text></TouchableOpacity>
                  )}
                  {selectedItem?.customerContact && (
                    <TouchableOpacity style={styles.contactOption} onPress={() => handleContact('confirm', 'customer')}><Ionicons name="checkmark-done-outline" size={22} color={theme.accent} /><Text style={[styles.contactOptionText, { color: theme.textMain }]}>확정문자 보내기</Text></TouchableOpacity>
                  )}
                  <TouchableOpacity style={styles.contactOption} onPress={() => handleContact('confirm', 'dealer')}><Ionicons name="checkmark-done" size={22} color={theme.accent} /><Text style={[styles.contactOptionText, { color: theme.textMain }]}>딜러에게 확정문자 보내기</Text></TouchableOpacity>
                  <TouchableOpacity style={styles.contactOption} onPress={() => handleContact('sms', 'dealer')}><Ionicons name="mail" size={22} color={theme.accent} /><Text style={[styles.contactOptionText, { color: theme.textMain }]}>딜러에게 문자 보내기</Text></TouchableOpacity>
                  <TouchableOpacity style={[styles.contactOption, { borderBottomWidth: 0 }]} onPress={() => handleContact('copy', 'dealer')}><Ionicons name="copy-outline" size={22} color={theme.accent} /><Text style={[styles.contactOptionText, { color: theme.textMain }]}>번호 복사</Text></TouchableOpacity>
                </>
              ) : (
                <View style={styles.mapGroup}>
                  <TouchableOpacity style={styles.mapItem} onPress={() => handleLaunchMap('kakao')}><View style={[styles.mapIcon, { backgroundColor: '#FEE500' }]}><Ionicons name="chatbubble" size={20} color="#3C1E1E" /></View><Text style={{ color: theme.textMain }}>카카오</Text></TouchableOpacity>
                  <TouchableOpacity style={styles.mapItem} onPress={() => handleLaunchMap('naver')}><View style={[styles.mapIcon, { backgroundColor: '#03C75A' }]}><Text style={{ color: '#fff', fontWeight: 'bold' }}>N</Text></View><Text style={{ color: theme.textMain }}>네이버</Text></TouchableOpacity>
                  <TouchableOpacity style={styles.mapItem} onPress={() => handleLaunchMap('tmap')}><View style={[styles.mapIcon, { backgroundColor: '#fff', borderWidth: 1, borderColor: '#eee' }]}><Ionicons name="navigate" size={20} color="#FF0000" /></View><Text style={{ color: theme.textMain }}>TMAP</Text></TouchableOpacity>
                </View>
              )}
            </View>
          </Pressable>
        </Modal>

        <Modal visible={!!moreOptionsItem} transparent animationType="slide">
          <Pressable style={styles.modalOverlay} onPress={() => setMoreOptionsItem(null)}>
            <View style={[styles.modalContent, { backgroundColor: theme.card }]}>
              <View style={[styles.modalHandle, { backgroundColor: isDark ? '#444' : '#ddd' }]} />
              <Text style={[styles.modalTitle, { color: theme.textMain }]}>더 보기</Text>
              <TouchableOpacity
                style={styles.contactOption}
                onPress={() => {
                  const item = moreOptionsItem!;
                  setMoreOptionsItem(null);
                  setTimeout(() => openTimeChange(item), 300);
                }}
              >
                <Ionicons name="time-outline" size={22} color={theme.accent} />
                <Text style={[styles.contactOptionText, { color: theme.textMain }]}>시간 변경</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.contactOption}
                onPress={() => {
                  const item = moreOptionsItem!;
                  setMoreOptionsItem(null);
                  setTimeout(() => openRequestInfo(item), 300);
                }}
              >
                <Ionicons name="document-text-outline" size={22} color={theme.accent} />
                <Text style={[styles.contactOptionText, { color: theme.textMain }]}>요청사항 확인</Text>
              </TouchableOpacity>
              {!moreOptionsItem?.roundingRequested && (
                <TouchableOpacity
                  style={styles.contactOption}
                  onPress={() => {
                    const item = moreOptionsItem!;
                    setMoreOptionsItem(null);
                    setTimeout(() => handleRequestRounding(item), 300);
                  }}
                >
                  <Ionicons name="people-outline" size={22} color={theme.accent} />
                  <Text style={[styles.contactOptionText, { color: theme.textMain }]}>라운딩 요청</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={styles.contactOption}
                onPress={() => {
                  const item = moreOptionsItem!;
                  setMoreOptionsItem(null);
                  setTimeout(() => { setBundleAddItem(item); setBundleCarNumber(''); }, 300);
                }}
              >
                <Ionicons name="add-circle-outline" size={22} color={theme.accent} />
                <Text style={[styles.contactOptionText, { color: theme.textMain }]}>같은 장소 차량 추가</Text>
              </TouchableOpacity>
              {isAgentTier && (
                <TouchableOpacity
                  style={styles.contactOption}
                  onPress={() => {
                    const item = moreOptionsItem!;
                    setMoreOptionsItem(null);
                    setTimeout(() => openAgentAssign(item), 300);
                  }}
                >
                  <Ionicons name="person-circle-outline" size={22} color={theme.accent} />
                  <Text style={[styles.contactOptionText, { color: theme.textMain }]}>담당자 변경</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={[styles.contactOption, { borderBottomWidth: 0 }]}
                onPress={() => {
                  const item = moreOptionsItem;
                  setMoreOptionsItem(null);
                  setTimeout(() => { setCancelItem(item); setCancelReason(''); }, 300);
                }}
              >
                <Ionicons name="close-circle-outline" size={22} color="#e53e3e" />
                <Text style={[styles.contactOptionText, { color: '#e53e3e' }]}>예약 취소</Text>
              </TouchableOpacity>
            </View>
          </Pressable>
        </Modal>

        <Modal visible={!!bundleAddItem} transparent animationType="slide">
          <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
            <Pressable style={styles.modalOverlay} onPress={() => setBundleAddItem(null)}>
              <Pressable style={[styles.modalContent, { backgroundColor: theme.card }]} onPress={e => e.stopPropagation()}>
                <View style={[styles.modalHandle, { backgroundColor: isDark ? '#444' : '#ddd' }]} />
                <Text style={[styles.modalTitle, { color: theme.textMain }]}>같은 장소 차량 추가</Text>
                <Text style={{ color: theme.textSub, fontSize: 13, marginBottom: 14, lineHeight: 19 }}>
                  {bundleAddItem?.address}
                  {'\n'}같은 방문지·같은 일정으로 한 건이 추가되고, 담당은 그대로 나입니다.
                </Text>
                <TextInput
                  value={bundleCarNumber}
                  onChangeText={setBundleCarNumber}
                  placeholder="추가할 차량번호 (예: 12가 3456)"
                  placeholderTextColor={theme.textSub}
                  autoCorrect={false}
                  style={{
                    height: 50, borderRadius: 12, borderWidth: 1, borderColor: theme.border,
                    backgroundColor: theme.timeSlotBg, paddingHorizontal: 14,
                    fontSize: 16, fontWeight: '600', color: theme.textMain,
                  }}
                />
                <TouchableOpacity
                  style={{
                    height: 52, borderRadius: 14, backgroundColor: theme.accent,
                    alignItems: 'center', justifyContent: 'center', marginTop: 16,
                    opacity: bundleSaving || !bundleCarNumber.trim() ? 0.5 : 1,
                  }}
                  disabled={bundleSaving || !bundleCarNumber.trim()}
                  onPress={handleAddBundleVehicle}
                >
                  {bundleSaving
                    ? <ActivityIndicator color="#fff" />
                    : <Text style={{ color: '#fff', fontSize: 16, fontWeight: '700' }}>추가하기</Text>}
                </TouchableOpacity>
              </Pressable>
            </Pressable>
          </KeyboardAvoidingView>
        </Modal>

        <Modal visible={!!contactEditItem} transparent animationType="slide">
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          >
            <Pressable style={styles.modalOverlay} onPress={() => setContactEditItem(null)}>
              <Pressable style={[styles.modalContent, { backgroundColor: theme.card }]}>
                <View style={[styles.modalHandle, { backgroundColor: isDark ? '#444' : '#ddd' }]} />
                <Text style={[styles.modalTitle, { color: theme.textMain }]}>고객번호 수정</Text>
                <TextInput
                  value={contactEditValue}
                  onChangeText={setContactEditValue}
                  placeholder="예: 010-1234-5678"
                  placeholderTextColor={theme.textSub}
                  keyboardType="phone-pad"
                  autoFocus
                  style={{
                    borderWidth: 1,
                    borderColor: theme.border,
                    borderRadius: 10,
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    fontSize: 16,
                    color: theme.textMain,
                    marginTop: 8,
                  }}
                />
                <TouchableOpacity
                  style={[styles.timeConfirmBtn, { backgroundColor: theme.accent, marginTop: 16 }]}
                  onPress={handleContactSave}
                  disabled={contactSaving}
                >
                  {contactSaving
                    ? <ActivityIndicator color="#fff" size="small" />
                    : <Text style={[styles.timeConfirmText, { color: '#fff' }]}>저장하기</Text>
                  }
                </TouchableOpacity>
              </Pressable>
            </Pressable>
          </KeyboardAvoidingView>
        </Modal>

        <Modal visible={!!memoEditItem} transparent animationType="slide">
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          >
            <Pressable style={styles.modalOverlay} onPress={() => setMemoEditItem(null)}>
              <Pressable style={[styles.modalContent, { backgroundColor: theme.card }]}>
                <View style={[styles.modalHandle, { backgroundColor: isDark ? '#444' : '#ddd' }]} />
                <Text style={[styles.modalTitle, { color: theme.textMain }]}>진단사 메모</Text>
                <TextInput
                  value={memoEditValue}
                  onChangeText={setMemoEditValue}
                  placeholder="특이사항 등을 자유롭게 적어두세요"
                  placeholderTextColor={theme.textSub}
                  multiline
                  numberOfLines={5}
                  textAlignVertical="top"
                  autoFocus
                  style={{
                    borderWidth: 1,
                    borderColor: theme.border,
                    borderRadius: 10,
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    fontSize: 15,
                    color: theme.textMain,
                    marginTop: 8,
                    minHeight: 120,
                  }}
                />
                <TouchableOpacity
                  style={[styles.timeConfirmBtn, { backgroundColor: theme.accent, marginTop: 16 }]}
                  onPress={handleMemoSave}
                  disabled={memoSaving}
                >
                  {memoSaving
                    ? <ActivityIndicator color="#fff" size="small" />
                    : <Text style={[styles.timeConfirmText, { color: '#fff' }]}>저장하기</Text>
                  }
                </TouchableOpacity>
              </Pressable>
            </Pressable>
          </KeyboardAvoidingView>
        </Modal>

        <Modal visible={!!requestInfoItem} transparent animationType="slide">
          <Pressable style={styles.modalOverlay} onPress={() => setRequestInfoItem(null)}>
            <Pressable style={[styles.modalContent, { backgroundColor: theme.card }]}>
              <View style={[styles.modalHandle, { backgroundColor: isDark ? '#444' : '#ddd' }]} />
              <Text style={[styles.modalTitle, { color: theme.textMain }]}>요청사항 확인</Text>

              <Text style={[styles.label, { marginTop: 4 }]}>딜러정보</Text>
              <Text style={{ fontSize: 15, color: theme.textMain, marginTop: 2, marginBottom: 12 }}>
                {requestInfoItem?.dealerName || '없음'}
              </Text>

              {!!requestInfoItem?.dealerContact && (
                <>
                  <Text style={[styles.label, { marginTop: 4 }]}>딜러 연락처</Text>
                  <Text style={{ fontSize: 15, color: theme.textMain, marginTop: 2, marginBottom: 12 }}>
                    {requestInfoItem.dealerContact}
                  </Text>
                </>
              )}

              {!!requestInfoItem?.listingUrl && (
                <>
                  <Text style={[styles.label, { marginTop: 4 }]}>매물 링크</Text>
                  <Text style={{ fontSize: 14, color: theme.textMain, marginTop: 2, marginBottom: 12 }}>
                    {requestInfoItem.listingUrl}
                  </Text>
                </>
              )}

              <Text style={[styles.label, { marginTop: 4 }]}>방문일시</Text>
              <Text style={{ fontSize: 15, color: theme.textMain, marginTop: 2, marginBottom: 12 }}>
                {requestInfoItem?.preferredDateTime}
              </Text>

              <Text style={[styles.label, { marginTop: 4 }]}>진단 장소</Text>
              <Text style={{ fontSize: 15, color: theme.textMain, marginTop: 2, marginBottom: 12 }}>
                {requestInfoItem?.address}
                {requestInfoItem?.detailAddress ? ` ${requestInfoItem.detailAddress}` : ''}
              </Text>

              <Text style={[styles.label, { marginTop: 4 }]}>추가 전달사항</Text>
              <View style={{
                borderWidth: 1, borderColor: theme.border, borderRadius: 10,
                paddingHorizontal: 14, paddingVertical: 10, marginTop: 6,
                backgroundColor: isDark ? '#1e1e1e' : '#f7f7f7',
              }}>
                <Text style={{ fontSize: 14, color: theme.textMain, lineHeight: 20 }}>
                  {requestInfoItem?.additionalMemo || '전달사항이 없습니다.'}
                </Text>
              </View>
            </Pressable>
          </Pressable>
        </Modal>

        <Modal visible={!!agentAssignItem} transparent animationType="slide">
          <Pressable style={styles.modalOverlay} onPress={() => setAgentAssignItem(null)}>
            <Pressable style={[styles.modalContent, { backgroundColor: theme.card, maxHeight: '70%' }]}>
              <View style={[styles.modalHandle, { backgroundColor: isDark ? '#444' : '#ddd' }]} />
              <Text style={[styles.modalTitle, { color: theme.textMain }]}>평가사 지정 배정</Text>
              <Text style={{ fontSize: 13, color: theme.textSub, marginTop: -8, marginBottom: 12 }}>
                {agentAssignItem?.carNumber} · {agentAssignItem?.preferredDateTime}
              </Text>
              <ScrollView style={{ maxHeight: 360 }}>
                {agentDriverList.length === 0 ? (
                  <Text style={{ color: theme.textSub, textAlign: 'center', paddingVertical: 20 }}>배정 가능한 평가사가 없습니다.</Text>
                ) : agentDriverList.map(d => (
                  <TouchableOpacity
                    key={d.id}
                    style={styles.contactOption}
                    disabled={agentAssigning}
                    onPress={() => handleAgentAssign(d.id, d.name)}
                  >
                    <Ionicons name="person-circle-outline" size={22} color={theme.accent} />
                    <Text style={[styles.contactOptionText, { color: theme.textMain }]}>{d.name}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              {agentAssigning && <ActivityIndicator color={theme.accent} style={{ marginTop: 12 }} />}
            </Pressable>
          </Pressable>
        </Modal>

        <Modal visible={!!cancelItem} animationType="slide" transparent={false}>
          <View style={[styles.timeModalSafe, { backgroundColor: theme.modalBg, paddingTop: insets.top }]}>
            <View style={styles.timeModalHeader}>
              <TouchableOpacity onPress={() => { setCancelItem(null); setCancelReason(''); }} style={styles.timeModalClose}>
                <Ionicons name="chevron-back" size={26} color={theme.textMain} />
              </TouchableOpacity>
              <View style={{ width: 40 }} />
            </View>
            <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
              <Text style={[styles.timeModalTitle, { color: theme.textMain, paddingHorizontal: 20, paddingTop: 4, paddingBottom: 20, fontSize: 22 }]}>
                예약 취소 사유를{'\n'}선택해 주세요
              </Text>
              <View style={styles.cancelInfoBox}>
                {[
                  { label: '차종', value: cancelItem?.carModel || '-' },
                  { label: '차량 번호', value: cancelItem?.carNumber || '-' },
                  { label: '위치', value: cancelItem ? `${cancelItem.address}${cancelItem.detailAddress ? ` ${cancelItem.detailAddress}` : ''}` : '-' },
                  { label: '시간', value: cancelItem?.preferredDateTime || '-' },
                ].map(row => (
                  <View key={row.label} style={styles.cancelInfoRow}>
                    <Text style={[styles.cancelInfoLabel, { color: theme.textSub }]}>{row.label}</Text>
                    <Text style={[styles.cancelInfoValue, { color: theme.textMain }]}>{row.value}</Text>
                  </View>
                ))}
              </View>
              <View style={[styles.cancelDivider, { backgroundColor: theme.border }]} />
              {CANCEL_REASONS.map(reason => {
                const selected = cancelReason === reason.id;
                return (
                  <TouchableOpacity key={reason.id} style={styles.cancelOption} onPress={() => setCancelReason(reason.id)}>
                    <View style={[styles.cancelRadio, { borderColor: selected ? theme.accent : '#888' }]}>
                      {selected && <View style={[styles.cancelRadioInner, { backgroundColor: theme.accent }]} />}
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.cancelOptionText, { color: theme.textMain }]}>{reason.label}</Text>
                      {reason.note && <Text style={[styles.cancelOptionNote, { color: theme.textSub }]}>{reason.note}</Text>}
                    </View>
                  </TouchableOpacity>
                );
              })}
              {cancelReason === '판매자 노쇼' && (
                <View style={{ marginTop: 8 }}>
                  <View style={[styles.cancelDivider, { backgroundColor: theme.border }]} />
                  <Text style={[styles.ampmLabel, { color: theme.textMain, marginBottom: 4 }]}>
                    현장 사진 ({noshowShots.length}/2)
                  </Text>
                  <Text style={[styles.cancelOptionNote, { color: theme.textSub, paddingHorizontal: 16, marginBottom: 8 }]}>
                    1장은 차량이 보이게, 1장은 주변이 보이게 촬영해주세요.{'\n'}
                    촬영한 시각과 위치가 함께 기록되어 헛걸음 보상 확인에 쓰입니다.{'\n'}
                    갤러리 선택은 안 되고 지금 촬영만 가능합니다.
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16 }}>
                    {noshowShots.map((shot, i) => (
                      <View key={i} style={{ width: 72, height: 72, borderRadius: 8, overflow: 'hidden' }}>
                        <Image source={{ uri: shot.uri }} style={{ width: '100%', height: '100%' }} resizeMethod="resize" />
                        <TouchableOpacity
                          style={{ position: 'absolute', top: 0, right: 0, backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: 10, padding: 2 }}
                          onPress={() => setNoshowShots(prev => prev.filter((_, idx) => idx !== i))}
                        >
                          <Ionicons name="close" size={14} color="#fff" />
                        </TouchableOpacity>
                      </View>
                    ))}
                    {noshowShots.length < 2 && (
                      <TouchableOpacity
                        style={{ width: 72, height: 72, borderRadius: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: theme.border, justifyContent: 'center', alignItems: 'center' }}
                        onPress={() => captureNoshowShot(noshowShots.length === 0 ? '차량' : '주변')}
                      >
                        <Ionicons name="camera" size={20} color={theme.textSub} />
                        <Text style={{ color: theme.textSub, fontSize: 10, marginTop: 2 }}>
                          {noshowShots.length === 0 ? '차량' : '주변'}
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              )}
              {cancelReason === '판매자의 예약 취소' && (
                <View style={{ marginTop: 8 }}>
                  <View style={[styles.cancelDivider, { backgroundColor: theme.border }]} />
                  <Text style={[styles.ampmLabel, { color: theme.textMain, marginBottom: 4 }]}>
                    판매자가 요청한 시간
                  </Text>
                  <Text style={[styles.cancelOptionNote, { color: theme.textSub, paddingHorizontal: 16, marginBottom: 8 }]}>
                    판매자가 원하는 시간을 골라주세요. 그 시간이 평가사님 활동시간 밖이면
                    불이익 없이 다른 평가사에게 재배정됩니다.
                  </Text>
                  <DateTimePicker
                    date={cancelNewDate}
                    time={cancelNewTime}
                    onDate={setCancelNewDate}
                    onTime={setCancelNewTime}
                    theme={theme}
                  />
                </View>
              )}
              <View style={{ height: 120 }} />
            </ScrollView>
            <View style={[styles.timeModalBottom, { backgroundColor: theme.modalBg, borderTopColor: theme.border, paddingBottom: Math.max(insets.bottom, 16) }]}>
              <TouchableOpacity
                style={[styles.timeConfirmBtn, { backgroundColor: cancelReason ? '#e53e3e' : (isDark ? '#333' : '#ddd') }]}
                onPress={handleCancel}
                disabled={!cancelReason || cancelling}
              >
                {cancelling || noshowUploading
                  ? <ActivityIndicator color="#fff" size="small" />
                  : <Text style={[styles.timeConfirmText, { color: cancelReason ? '#fff' : theme.textSub }]}>예약 취소</Text>
                }
              </TouchableOpacity>
            </View>
          </View>
        </Modal>


        {activeTab === 'upcoming' && filteredData.length > 0 && (
          <View style={styles.fabContainer} pointerEvents="box-none">
            <TouchableOpacity
              style={styles.mapFab}
              onPress={handleOpenKakaoMap}
              activeOpacity={0.85}
            >
              <Ionicons name="map" size={22} color="#fff" />
              <Text style={styles.mapFabText}>
                {`지도 보기 (${filteredData.length}곳)`}
              </Text>
            </TouchableOpacity>
          </View>
        )}

      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  container: { flex: 1 },

  tabBar: { flexDirection: 'row', borderBottomWidth: 1 },
  tabItem: { flex: 1, alignItems: 'center', paddingVertical: 15 },
  tabText: { fontSize: 15, fontWeight: 'bold' },
  tabBadge: {
    marginLeft: 5, minWidth: 18, height: 18, borderRadius: 9,
    backgroundColor: '#e53e3e', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4,
  },
  tabBadgeText: { color: '#fff', fontSize: 11, fontWeight: 'bold' },
  searchBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1 },
  searchInput: { flex: 1, fontSize: 15, padding: 0 },
  urgentBadge: {
    alignSelf: 'flex-start', backgroundColor: '#e53e3e', borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 4, marginBottom: 8,
  },
  urgentBadgeText: { color: '#fff', fontSize: 12, fontWeight: 'bold' },
  exportBadge: {
    alignSelf: 'flex-start', backgroundColor: '#b45309', borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 4, marginBottom: 8,
  },
  exportBadgeText: { color: '#fff', fontSize: 12, fontWeight: 'bold' },
  outsourcedBadge: {
    alignSelf: 'flex-start', backgroundColor: '#475569', borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 4, marginBottom: 8,
  },
  outsourcedBadgeText: { color: '#fff', fontSize: 12, fontWeight: 'bold' },
  escortBadge: {
    alignSelf: 'flex-start', backgroundColor: '#0f766e', borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 4, marginBottom: 8,
  },
  escortBadgeText: { color: '#fff', fontSize: 12, fontWeight: 'bold' },
  remoteInspectionBadge: {
    alignSelf: 'flex-start', backgroundColor: '#4f46e5', borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 4, marginBottom: 8,
  },
  remoteInspectionBadgeText: { color: '#fff', fontSize: 12, fontWeight: 'bold' },
  remoteBadge: {
    alignSelf: 'flex-start', backgroundColor: '#dc2626', borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 4, marginBottom: 8,
  },
  semiRemoteBadge: {
    alignSelf: 'flex-start', backgroundColor: '#ea580c', borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 4, marginBottom: 8,
  },
  remoteBadgeText: { color: '#fff', fontSize: 12, fontWeight: 'bold' },
  bundleBadge: {
    alignSelf: 'flex-start', backgroundColor: '#7c3aed', borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 4, marginBottom: 8,
  },
  bundleBadgeText: { color: '#fff', fontSize: 12, fontWeight: 'bold' },

  dateStripScroll: { height: 72, minHeight: 72, maxHeight: 72, flexGrow: 0 },
  dateStripContent: { paddingHorizontal: 12, paddingVertical: 6, gap: 6, alignItems: 'stretch' },
  dateChip: { borderRadius: 12, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  dateChipFixed: { width: 52, height: 56, minHeight: 56, maxHeight: 56 },
  dateChipAllText: { fontSize: 14, fontWeight: '700', lineHeight: 18, includeFontPadding: false, textAlign: 'center' },
  dateChipDay: { fontSize: 12, fontWeight: '600', lineHeight: 16, includeFontPadding: false, textAlign: 'center' },
  dateChipNum: { fontSize: 15, fontWeight: '700', lineHeight: 18, marginTop: 2, includeFontPadding: false, textAlign: 'center' },
  dateChipDot: { width: 3, height: 3, borderRadius: 2, marginTop: 1 },

  card: { padding: 20, borderBottomWidth: 1 },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 15 },
  cardTitle: { fontSize: 18, fontWeight: 'bold' },
  statusBadge: { fontSize: 12, fontWeight: 'bold' },
  infoSection: { marginBottom: 20 },
  infoRow: { flexDirection: 'row', marginBottom: 6 },
  label: { color: '#888', width: 70, fontSize: 14 },
  value: { flex: 1, fontSize: 14 },
  adminMemoBox: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, borderWidth: 1, borderRadius: 10, padding: 10, marginBottom: 12 },
  adminMemoText: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: '600' },

  btnGroup: { flexDirection: 'row', gap: 8 },
  subCardBtn: { flex: 1, padding: 12, borderRadius: 8, alignItems: 'center' },
  mainBtn: { padding: 15, borderRadius: 8, alignItems: 'center' },
  subBtn: { padding: 12, borderRadius: 8, alignItems: 'center' },
  subBtnText: { fontWeight: 'bold' },

  emptyWrap: { alignItems: 'center', paddingTop: 60 },
  emptyText: { fontSize: 15 },

  timeModalSafe: { flex: 1 },
  timeModalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 14 },
  timeModalClose: { padding: 4 },
  timeModalTitle: { fontSize: 18, fontWeight: 'bold' },
  timeModalDateHeader: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4 },
  timeModalDateText: { fontSize: 22, fontWeight: 'bold' },
  timeModalSub: { fontSize: 14, marginTop: 4 },
  timeDateScroll: { marginTop: 16, marginBottom: 4 },
  timeDateChip: { width: 56, height: 70, borderRadius: 14, alignItems: 'center', justifyContent: 'center', gap: 4 },
  timeDateChipDay: { fontSize: 12, fontWeight: '600' },
  timeDateChipNum: { fontSize: 20, fontWeight: 'bold' },
  timeDivider: { height: 1, marginHorizontal: 20, marginVertical: 16 },
  ampmLabel: { fontSize: 16, fontWeight: 'bold', paddingHorizontal: 20, marginBottom: 12 },
  timeGrid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 16, gap: 10, marginBottom: 20 },
  timeSlotBtn: { width: (SCREEN_W - 16 * 2 - 10 * 2) / 3, paddingVertical: 16, borderRadius: 12, alignItems: 'center' },
  timeSlotText: { fontSize: 16, fontWeight: '600' },
  timeModalBottom: { paddingHorizontal: 20, paddingVertical: 16, borderTopWidth: 1 },
  timeConfirmBtn: { height: 54, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  timeConfirmText: { fontSize: 17, fontWeight: 'bold' },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  modalContent: { borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, paddingBottom: 50 },
  modalHandle: { width: 40, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 20 },
  modalTitle: { fontSize: 20, fontWeight: 'bold', marginBottom: 20, textAlign: 'center' },
  contactOption: { flexDirection: 'row', alignItems: 'center', paddingVertical: 18, borderBottomWidth: 0.5, borderBottomColor: '#333' },
  contactOptionText: { fontSize: 16, marginLeft: 15 },
  mapGroup: { flexDirection: 'row', justifyContent: 'space-around', marginTop: 10 },
  mapItem: { alignItems: 'center' },
  mapIcon: { width: 50, height: 50, borderRadius: 12, justifyContent: 'center', alignItems: 'center', marginBottom: 8 },

  moreBtnCard: { width: 46, height: 46, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  ratingBadge: { flexDirection: 'row', alignItems: 'center', padding: 8, borderRadius: 8 },

  cancelInfoBox: { backgroundColor: 'transparent', paddingHorizontal: 20, paddingTop: 20, paddingBottom: 16, gap: 6 },
  cancelInfoRow: { flexDirection: 'row', marginBottom: 4 },
  cancelInfoLabel: { color: '#888', width: 70, fontSize: 14 },
  cancelInfoValue: { flex: 1, fontSize: 14 },
  cancelDivider: { height: 1, marginHorizontal: 20, marginVertical: 8 },
  cancelOption: { flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: 20, paddingVertical: 18, gap: 14 },
  cancelOptionText: { fontSize: 16, fontWeight: '600' },
  cancelOptionNote: { fontSize: 13, marginTop: 3 },
  cancelRadio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  cancelRadioInner: { width: 10, height: 10, borderRadius: 5 },

  moreBtn: { justifyContent: 'center', alignItems: 'center', paddingHorizontal: 4 },
  drawerOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', flexDirection: 'row', justifyContent: 'flex-end' },
  drawer: { width: DRAWER_W, height: '100%', justifyContent: 'space-between', shadowColor: '#000', shadowOpacity: 0.3, shadowOffset: { width: -3, height: 0 }, shadowRadius: 10, elevation: 20 },
  drawerFooter: { alignItems: 'center', paddingTop: 12 },
  drawerFooterText: { fontSize: 12, fontWeight: '500' },
  drawerHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 18, borderBottomWidth: 1 },
  drawerTitle: { fontSize: 17, fontWeight: '700' },
  drawerItem: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 18, borderBottomWidth: 1, gap: 14 },
  drawerItemIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  drawerItemText: { flex: 1, fontSize: 15, fontWeight: '500' },
  menuItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 16 },
  menuItemText: { fontSize: 15, fontWeight: '500' },

  fabContainer: { position: 'absolute', bottom: 28, left: 0, right: 0, alignItems: 'center' },
  mapFab: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: '#63489a', paddingHorizontal: 22, paddingVertical: 14, borderRadius: 30,
    shadowColor: '#63489a', shadowOpacity: 0.4, shadowOffset: { width: 0, height: 4 }, shadowRadius: 10, elevation: 8,
  },
  mapFabText: { color: '#fff', fontWeight: '700', fontSize: 15 },
});
