import React, { useState, useEffect, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  SafeAreaView,
  StatusBar,
  TouchableOpacity,
  FlatList,
  Modal,
  TextInput,
  ActivityIndicator,
  Alert,
  ScrollView,
  RefreshControl,
  Switch
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { supabase } from './src/lib/supabase';
import { Student, Lesson, Payment } from './src/types';
import AuthScreen from './src/screens/AuthScreen';
import type { Session, User } from '@supabase/supabase-js';

const MONTH_NAMES = [
  'Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran',
  'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'
];

const MONTH_SHORT_NAMES = [
  'Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz',
  'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'
];

const WEEKDAY_SHORT_NAMES = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];

const PAYMENT_METHODS = ['Nakit', 'IBAN', 'Kurum', 'Diğer'];

// 40 dakikalık sabit ücretli dersler DB'de hours = 0.67 olarak saklanır
const FORTY_MIN_HOURS = 0.67;

const DURATION_OPTIONS = [
  { value: String(FORTY_MIN_HOURS), label: '40 dk', isFortyMin: true },
  { value: '1', label: '1 Saat', isFortyMin: false },
  { value: '1.5', label: '1.5 Saat', isFortyMin: false },
  { value: '2', label: '2 Saat', isFortyMin: false },
  { value: '3', label: '3 Saat', isFortyMin: false },
];

const isFortyMinHours = (hours: number) => Math.abs(hours - FORTY_MIN_HOURS) < 0.01;

const getLessonMinutes = (hours: number) =>
  isFortyMinHours(hours) ? 40 : Math.round(hours * 60);

const getLessonTotal = (hours: number, hourlyRate: number) =>
  isFortyMinHours(hours) ? hourlyRate : hours * hourlyRate;

const formatMinutes = (totalMinutes: number, capitalizeUnit = true) => {
  const unit = capitalizeUnit ? 'Saat' : 'saat';
  if (totalMinutes <= 0) return `0 ${unit}`;
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (m === 0) return `${h} ${unit}`;
  if (m === 30) return `${h}.5 ${unit}`;
  if (h === 0) return `${m} dk`;
  return `${h}s ${m}dk`;
};

const formatLessonDuration = (hours: number) =>
  formatMinutes(getLessonMinutes(hours), true);

const formatLocalDate = (date: Date) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const formatTurkishDate = (dateStr: string, shortMonth = false) => {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  const monthIdx = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);
  const monthLabel = (shortMonth ? MONTH_SHORT_NAMES : MONTH_NAMES)[monthIdx] || parts[1];
  return `${day} ${monthLabel}`;
};

const formatTurkishDateWithDay = (dateStr: string, includeYear = false) => {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  const year = parseInt(parts[0], 10);
  const monthIdx = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);
  const localDate = new Date(year, monthIdx, day);
  const weekday = WEEKDAY_SHORT_NAMES[(localDate.getDay() + 6) % 7] || '';
  if (includeYear) {
    const shortMonth = MONTH_SHORT_NAMES[monthIdx] || parts[1];
    return `${day} ${shortMonth} ${year} ${weekday}`;
  }
  const monthLabel = MONTH_NAMES[monthIdx] || parts[1];
  return `${day} ${monthLabel} ${weekday}`;
};

const shiftMonthYear = (month: number, year: number, delta: number) => {
  const total = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return { month: nextMonth, year: nextYear };
};

// YYYY-MM-DD veya YYYY-M-D tarihini doğrular ve normalize eder (örn. 2027-02-29 gibi geçersiz günleri engeller)
const normalizeAndValidateDate = (raw: string): string | null => {
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (!match) return null;
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(year, month - 1, day);
  if (check.getFullYear() !== year || check.getMonth() + 1 !== month || check.getDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

const shiftDateByDays = (dateStr: string, deltaDays: number): string => {
  const normalized = normalizeAndValidateDate(dateStr);
  const base = normalized
    ? new Date(
        parseInt(normalized.slice(0, 4), 10),
        parseInt(normalized.slice(5, 7), 10) - 1,
        parseInt(normalized.slice(8, 10), 10)
      )
    : new Date();
  base.setDate(base.getDate() + deltaDays);
  return formatLocalDate(base);
};

// Supabase 1.000 satır limitine takılmadan tüm kayıtları sayfalı çeken yardımcı
const fetchAllPaginated = async <T,>(
  buildQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>
): Promise<{ data: T[]; error: any }> => {
  const pageSize = 1000;
  let allRows: T[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await buildQuery(from, from + pageSize - 1);
    if (error) return { data: allRows, error };
    if (!data || data.length === 0) break;
    allRows = allRows.concat(data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return { data: allRows, error: null };
};

// Ders ve Ödeme modalları için kaydırmasız, takvimli tarih seçici bileşeni
function InlineDatePicker({
  value,
  onChange,
  isDarkMode,
}: {
  value: string;
  onChange: (nextDate: string) => void;
  isDarkMode: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const parsed = normalizeAndValidateDate(value);
  const todayIso = formatLocalDate(new Date());

  const initYear = parsed ? parseInt(parsed.slice(0, 4), 10) : new Date().getFullYear();
  const initMonth = parsed ? parseInt(parsed.slice(5, 7), 10) : new Date().getMonth() + 1;

  const [viewYear, setViewYear] = useState(initYear);
  const [viewMonth, setViewMonth] = useState(initMonth);

  const toggleOpen = () => {
    if (!isOpen) {
      setViewYear(initYear);
      setViewMonth(initMonth);
    }
    setIsOpen(prev => !prev);
  };

  const weeks = useMemo(() => {
    const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
    const firstOffset = (new Date(viewYear, viewMonth - 1, 1).getDay() + 6) % 7;
    const mStr = String(viewMonth).padStart(2, '0');
    const cells: Array<{ day: number; dateStr: string } | null> = [];
    for (let i = 0; i < firstOffset; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ day: d, dateStr: `${viewYear}-${mStr}-${String(d).padStart(2, '0')}` });
    }
    while (cells.length % 7 !== 0) cells.push(null);
    const out: Array<Array<{ day: number; dateStr: string } | null>> = [];
    for (let i = 0; i < cells.length; i += 7) out.push(cells.slice(i, i + 7));
    return out;
  }, [viewYear, viewMonth]);

  return (
    <View>
      <View style={styles.inlineDateRow}>
        <TouchableOpacity
          style={[styles.inlineDateStepBtn, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}
          onPress={() => onChange(shiftDateByDays(value, -1))}
          activeOpacity={0.7}
        >
          <Ionicons name="chevron-back" size={16} color={isDarkMode ? '#E2E8F0' : '#334155'} />
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.inlineDateDisplayBtn,
            isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
            isOpen && (isDarkMode ? { borderColor: '#6366F1', backgroundColor: '#312E81' } : { borderColor: '#4F46E5', backgroundColor: '#EEF2FF' }),
          ]}
          onPress={toggleOpen}
          activeOpacity={0.75}
        >
          <Ionicons
            name="calendar-outline"
            size={15}
            color={isOpen ? (isDarkMode ? '#C7D2FE' : '#4F46E5') : (isDarkMode ? '#818CF8' : '#4F46E5')}
          />
          <Text
            style={[
              styles.inlineDateDisplayText,
              isDarkMode && { color: '#F8FAFC' },
              isOpen && !isDarkMode && { color: '#4F46E5' },
            ]}
            numberOfLines={1}
          >
            {parsed ? formatTurkishDateWithDay(parsed, true) : (value || 'Tarih seç')}
          </Text>
          <Ionicons
            name={isOpen ? 'chevron-up' : 'chevron-down'}
            size={14}
            color={isDarkMode ? '#94A3B8' : '#64748B'}
          />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.inlineDateStepBtn, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}
          onPress={() => onChange(shiftDateByDays(value, 1))}
          activeOpacity={0.7}
        >
          <Ionicons name="chevron-forward" size={16} color={isDarkMode ? '#E2E8F0' : '#334155'} />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.inlineDateTodayBtn, isDarkMode && { backgroundColor: '#312E81', borderColor: '#6366F1' }]}
          onPress={() => {
            onChange(todayIso);
            setIsOpen(false);
          }}
          activeOpacity={0.75}
        >
          <Text style={[styles.inlineDateTodayText, isDarkMode && { color: '#C7D2FE' }]}>Bugün</Text>
        </TouchableOpacity>
      </View>

      {isOpen && (
        <View style={[styles.inlineCalendarCard, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
          <View style={styles.inlineCalendarHeader}>
            <TouchableOpacity
              style={[styles.inlineCalendarNavBtn, isDarkMode && { backgroundColor: '#1E293B' }]}
              onPress={() => {
                const prev = shiftMonthYear(viewMonth, viewYear, -1);
                setViewMonth(prev.month);
                setViewYear(prev.year);
              }}
            >
              <Ionicons name="chevron-back" size={16} color={isDarkMode ? '#E2E8F0' : '#334155'} />
            </TouchableOpacity>

            <Text style={[styles.inlineCalendarMonthTitle, isDarkMode && { color: '#F8FAFC' }]}>
              {MONTH_NAMES[viewMonth - 1]} {viewYear}
            </Text>

            <TouchableOpacity
              style={[styles.inlineCalendarNavBtn, isDarkMode && { backgroundColor: '#1E293B' }]}
              onPress={() => {
                const next = shiftMonthYear(viewMonth, viewYear, 1);
                setViewMonth(next.month);
                setViewYear(next.year);
              }}
            >
              <Ionicons name="chevron-forward" size={16} color={isDarkMode ? '#E2E8F0' : '#334155'} />
            </TouchableOpacity>
          </View>

          <View style={styles.calendarWeekRow}>
            {WEEKDAY_SHORT_NAMES.map(dn => (
              <Text key={dn} style={[styles.calendarWeekdayText, isDarkMode && { color: '#94A3B8' }]}>
                {dn}
              </Text>
            ))}
          </View>

          {weeks.map((week, wIdx) => (
            <View key={`ip-w-${wIdx}`} style={styles.calendarWeekRow}>
              {week.map((cell, cIdx) => {
                if (!cell) {
                  return <View key={`ip-e-${wIdx}-${cIdx}`} style={styles.inlineCalCellEmpty} />;
                }
                const isSelected = parsed === cell.dateStr;
                const isToday = todayIso === cell.dateStr;
                return (
                  <TouchableOpacity
                    key={cell.dateStr}
                    style={[
                      styles.inlineCalCell,
                      isToday && !isSelected && (isDarkMode ? styles.calendarDayCellTodayDark : styles.calendarDayCellToday),
                      isSelected && styles.calendarDayCellSelected,
                    ]}
                    onPress={() => {
                      onChange(cell.dateStr);
                      setIsOpen(false);
                    }}
                    activeOpacity={0.7}
                  >
                    <Text
                      style={[
                        styles.inlineCalCellText,
                        isDarkMode && { color: '#CBD5E1' },
                        isSelected && { color: '#FFFFFF', fontWeight: '800' },
                      ]}
                    >
                      {cell.day}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          ))}

          {/* İsteğe bağlı manuel tarih yazma alanı */}
          <TextInput
            style={[
              styles.inlineDateManualInput,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155', color: '#F8FAFC' },
            ]}
            value={value}
            onChangeText={onChange}
            placeholder={todayIso}
            placeholderTextColor="#64748B"
          />
        </View>
      )}
    </View>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  // Dark Mode Durumu (Varsayılan: Gece modu açık mı?)
  const [isDarkMode, setIsDarkMode] = useState(false);

  const [activeTab, setActiveTab] = useState<'lessons' | 'students' | 'payments' | 'stats'>('lessons');

  // Veri durumları
  const [students, setStudents] = useState<Student[]>([]);
  const [allLessons, setAllLessons] = useState<Lesson[]>([]);
  const [allPayments, setAllPayments] = useState<Payment[]>([]);
  const [paymentsTableMissing, setPaymentsTableMissing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Filtreler: Varsayılan olarak bugünün ayını ve yılını al (Örn: Kasım = 11)
  const currentRealDate = new Date();
  const [selectedMonth, setSelectedMonth] = useState<number>(currentRealDate.getMonth() + 1); // 1-12
  const [selectedYear, setSelectedYear] = useState<number>(currentRealDate.getFullYear());
  const [selectedDateFilter, setSelectedDateFilter] = useState<string | null>(null); // 'YYYY-MM-DD'
  const [studentFilter, setStudentFilter] = useState<'all' | 'active' | 'passive'>('active');
  const [statsViewMode, setStatsViewMode] = useState<'student' | 'source'>('student'); // 'student' veya 'source'
  const [paymentsViewMode, setPaymentsViewMode] = useState<'ledger' | 'balances'>('ledger');
  const [paymentsPeriodScope, setPaymentsPeriodScope] = useState<'month' | 'all'>('month');
  const [balancesPeriodScope, setBalancesPeriodScope] = useState<'all' | 'month'>('all');
  const [paymentSearchQuery, setPaymentSearchQuery] = useState('');

  // Modal: Öğrenci Aylık Ders & Ödeme Karnesi
  const [detailStudent, setDetailStudent] = useState<Student | null>(null);
  const [detailPeriodScope, setDetailPeriodScope] = useState<'month' | 'all'>('month');
  const [detailMonth, setDetailMonth] = useState<number>(currentRealDate.getMonth() + 1);
  const [detailYear, setDetailYear] = useState<number>(currentRealDate.getFullYear());

  // Modal: Ödeme Ekle / Düzenle
  const [paymentModalVisible, setPaymentModalVisible] = useState(false);
  const [editingPayment, setEditingPayment] = useState<Payment | null>(null);
  const [paymentStudent, setPaymentStudent] = useState<Student | null>(null);
  const [paymentStudentSearch, setPaymentStudentSearch] = useState('');
  const [isPaymentDropdownOpen, setIsPaymentDropdownOpen] = useState(false);
  const [paymentPayerName, setPaymentPayerName] = useState('');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(formatLocalDate(new Date()));
  const [paymentMethod, setPaymentMethod] = useState('Nakit');
  const [paymentNotes, setPaymentNotes] = useState('');
  const [paymentError, setPaymentError] = useState<string | null>(null);

  // Ay Seçici Açılır Menü (Dropdown) Durumu
  const [isMonthPickerOpen, setIsMonthPickerOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState<number>(currentRealDate.getFullYear());
  // Açılır/Kapanır Mini Aylık Takvim Durumu
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);

  // Modal: Ders Ekle / Düzenle
  const [lessonModalVisible, setLessonModalVisible] = useState(false);
  const [editingLesson, setEditingLesson] = useState<Lesson | null>(null);
  const [selectedStudent, setSelectedStudent] = useState<Student | null>(null);
  const [studentSearchQuery, setStudentSearchQuery] = useState(''); // Öğrenci Arama Filtresi
  const [isDropdownOpen, setIsDropdownOpen] = useState(false); // Açılır Menü
  const [lessonDate, setLessonDate] = useState(formatLocalDate(new Date()));
  const [lessonHours, setLessonHours] = useState('1');
  const [lessonRate, setLessonRate] = useState('1000');
  const [lessonNotes, setLessonNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Modal: Öğrenci Ekle / Düzenle
  const [studentModalVisible, setStudentModalVisible] = useState(false);
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [studentName, setStudentName] = useState('');
  const [studentRate, setStudentRate] = useState('1000');
  const [studentSource, setStudentSource] = useState('Elden');
  const [studentColor, setStudentColor] = useState('#3B82F6');
  const [studentIsActive, setStudentIsActive] = useState(true);

  const colorPalette = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#14B8A6', '#F97316'];

  // Oturum Durumunu Dinle (Kullanıcı çıkış yapmadıkça şifre sormaz!)
  useEffect(() => {
    // Mevcut oturumu al
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setAuthLoading(false);
    });

    // Oturum değişikliklerini dinle
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
      setAuthLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  // Veri Çekme
  const fetchData = async () => {
    if (!session?.user) return;
    try {
      // 1. Öğrenciler (Sadece kendi öğrencileri)
      const { data: sData, error: sErr } = await supabase
        .from('students')
        .select('*')
        .eq('user_id', session.user.id)
        .order('is_active', { ascending: false })
        .order('name');
      if (sErr) throw sErr;
      if (sData) setStudents(sData);

      // 2. Tüm Dersler (1.000 satır limitine takılmadan sayfalı çekim)
      const { data: lData, error: lErr } = await fetchAllPaginated<Lesson>((from, to) =>
        supabase
          .from('lessons')
          .select('*, students(*)')
          .eq('user_id', session.user.id)
          .order('lesson_date', { ascending: false })
          .order('created_at', { ascending: false })
          .range(from, to)
      );
      if (lErr) throw lErr;
      setAllLessons(lData);

      // 3. Ödemeler (1.000 satır limitine takılmadan sayfalı çekim + tablo yoksa güvenli yakala)
      const { data: pData, error: pErr } = await fetchAllPaginated<Payment>((from, to) =>
        supabase
          .from('payments')
          .select('*, students(*)')
          .eq('user_id', session.user.id)
          .order('payment_date', { ascending: false })
          .order('created_at', { ascending: false })
          .range(from, to)
      );

      if (pErr) {
        const msg = (pErr.message || '').toLowerCase();
        if (
          pErr.code === '42P01' ||
          pErr.code === 'PGRST205' ||
          msg.includes('does not exist') ||
          msg.includes('schema cache')
        ) {
          setPaymentsTableMissing(true);
          setAllPayments([]);
        } else {
          console.warn('Ödemeler yüklenemedi:', pErr);
        }
      } else {
        setPaymentsTableMissing(false);
        setAllPayments(pData);
      }
    } catch (err: any) {
      Alert.alert('Hata', err.message || 'Veriler yüklenemedi');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (session?.user) {
      setLoading(true);
      fetchData();

      // Realtime senkronizasyon (Sadece kendi verileri)
      const channel = supabase
        .channel(`user-changes-${session.user.id}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', filter: `user_id=eq.${session.user.id}` },
          () => {
            fetchData();
          }
        )
        .subscribe();

      return () => {
        supabase.removeChannel(channel);
      };
    }
  }, [session?.user?.id]);

  const onRefresh = () => {
    setRefreshing(true);
    fetchData();
  };

  // Kaynak Bazlı Ders Saatlerini Mesaj Olarak Kopyalama (WhatsApp / SMS Formatı)
  const handleCopySourceSummary = async (srcName: string) => {
    // Sadece seçili aya ve o kaynağa ait dersler
    const sourceLessons = monthLessons.filter(l => (l.students?.source || 'Elden') === srcName);
    if (sourceLessons.length === 0) {
      Alert.alert('Bilgi', `${srcName} için bu ay kayıtlı ders bulunamadı.`);
      return;
    }

    // Öğrenci bazında süreleri dakika olarak topla (40 dk hassas hesabı için)
    const studentMinutesMap: { [sName: string]: number } = {};
    sourceLessons.forEach(l => {
      const name = l.students?.name || 'Öğrenci';
      studentMinutesMap[name] = (studentMinutesMap[name] || 0) + getLessonMinutes(l.hours);
    });

    const monthTitle = `${MONTH_NAMES[selectedMonth - 1]} ${selectedYear}`;
    let msg = `📅 *${monthTitle} - ${srcName} Dersi Dökümü*\n\n`;

    let totalMinutes = 0;
    Object.entries(studentMinutesMap)
      .sort((a, b) => b[1] - a[1])
      .forEach(([name, mins]) => {
        msg += `• ${name}: ${formatMinutes(mins, false)}\n`;
        totalMinutes += mins;
      });

    msg += `\n*Toplam Süre:* ${formatMinutes(totalMinutes, false)}`;

    await Clipboard.setStringAsync(msg);
    Alert.alert(
      'Kopyalandı! 📋✨',
      `${srcName} için ${monthTitle} ders saatleri panoya kopyalandı. Doğrudan WhatsApp veya mesaja yapıştırabilirsiniz.`
    );
  };

  const monthLessons = useMemo(() => {
    const monthStr = selectedMonth < 10 ? `0${selectedMonth}` : `${selectedMonth}`;
    const prefix = `${selectedYear}-${monthStr}`;
    return allLessons.filter(l => l.lesson_date && l.lesson_date.startsWith(prefix));
  }, [allLessons, selectedMonth, selectedYear]);

  // Günlük Takvim Filtresi
  const filteredLessons = useMemo(() => {
    if (selectedDateFilter) {
      return monthLessons.filter(l => l.lesson_date === selectedDateFilter);
    }
    return monthLessons;
  }, [monthLessons, selectedDateFilter]);

  // Ay içindeki günlerin ders sayıları (Mini takvim grid'i için)
  const daysInMonthWithLessons = useMemo(() => {
    const map: { [day: string]: number } = {};
    monthLessons.forEach(l => {
      map[l.lesson_date] = (map[l.lesson_date] || 0) + 1;
    });
    return map;
  }, [monthLessons]);

  const todayStr = formatLocalDate(currentRealDate);
  const daysCountInSelectedMonth = useMemo(
    () => new Date(selectedYear, selectedMonth, 0).getDate(),
    [selectedYear, selectedMonth]
  );

  // Pazartesi başlangıçlı 7 sütunlu aylık takvim matrisi
  const calendarWeeks = useMemo(() => {
    const firstWeekdayOffset = (new Date(selectedYear, selectedMonth - 1, 1).getDay() + 6) % 7;
    const monthStr = String(selectedMonth).padStart(2, '0');
    const cells: Array<{ day: number; dateStr: string } | null> = [];

    for (let i = 0; i < firstWeekdayOffset; i++) {
      cells.push(null);
    }
    for (let day = 1; day <= daysCountInSelectedMonth; day++) {
      const dayStr = String(day).padStart(2, '0');
      cells.push({ day, dateStr: `${selectedYear}-${monthStr}-${dayStr}` });
    }
    while (cells.length % 7 !== 0) {
      cells.push(null);
    }

    const weeks: Array<Array<{ day: number; dateStr: string } | null>> = [];
    for (let i = 0; i < cells.length; i += 7) {
      weeks.push(cells.slice(i, i + 7));
    }
    return weeks;
  }, [selectedYear, selectedMonth, daysCountInSelectedMonth]);

  // Seçili günden önceki/sonraki güne geçiş (< ve > okları)
  const shiftSelectedDay = (delta: number) => {
    if (!selectedDateFilter) return;
    const currentDay = parseInt(selectedDateFilter.split('-')[2], 10);
    const nextDay = currentDay + delta;
    if (nextDay < 1 || nextDay > daysCountInSelectedMonth) return;
    const monthStr = String(selectedMonth).padStart(2, '0');
    const dayStr = String(nextDay).padStart(2, '0');
    setSelectedDateFilter(`${selectedYear}-${monthStr}-${dayStr}`);
  };

  const selectedDayNumber = selectedDateFilter
    ? parseInt(selectedDateFilter.split('-')[2], 10)
    : null;

  // Seçili güne ait özet (ders seçiliyken üst başlıkta gösterilir)
  const filteredTotalIncome = useMemo(
    () => filteredLessons.reduce((acc, l) => acc + getLessonTotal(l.hours, l.hourly_rate), 0),
    [filteredLessons]
  );
  const filteredTotalMinutes = useMemo(
    () => filteredLessons.reduce((acc, l) => acc + getLessonMinutes(l.hours), 0),
    [filteredLessons]
  );

  // Ders Düzenleme Penceresini Aç
  const openEditLessonModal = (lesson: Lesson) => {
    setEditingLesson(lesson);
    const stu = students.find(s => s.id === lesson.student_id) || lesson.students || null;
    setSelectedStudent(stu);
    setLessonDate(lesson.lesson_date);
    setLessonHours(isFortyMinHours(lesson.hours) ? String(FORTY_MIN_HOURS) : String(lesson.hours));
    setLessonRate(String(lesson.hourly_rate));
    setLessonNotes(lesson.notes || '');
    setLessonModalVisible(true);
  };

  // Seçili döneme göre akıllı varsayılan tarih (farklı ay/yıldayken yanlış yıla yazmayı önler)
  const getSmartDefaultDate = () => {
    if (selectedDateFilter) return selectedDateFilter;
    const now = new Date();
    if (selectedMonth === now.getMonth() + 1 && selectedYear === now.getFullYear()) {
      return formatLocalDate(now);
    }
    return `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-01`;
  };

  // Yeni Ders Penceresini Aç
  const openNewLessonModal = (preselected?: Student) => {
    const defaultStudent = preselected || (students.find(s => s.is_active) || null);
    setEditingLesson(null);
    setSelectedStudent(defaultStudent);
    setStudentSearchQuery('');
    setIsDropdownOpen(false);
    setLessonDate(getSmartDefaultDate());
    setLessonHours('1');
    setLessonRate(defaultStudent ? String(defaultStudent.hourly_rate) : '1000');
    setLessonNotes('');
    setLessonModalVisible(true);
  };

  // Ders Kaydet (Ekle veya Güncelle)
  const handleSaveLesson = async () => {
    if (!selectedStudent) {
      Alert.alert('Uyarı', 'Lütfen bir öğrenci seçin');
      return;
    }
    const validLessonDate = normalizeAndValidateDate(lessonDate);
    if (!validLessonDate) {
      Alert.alert('Uyarı', 'Lütfen geçerli bir tarih seçin (YYYY-AA-GG)');
      return;
    }
    const hoursNum = parseFloat(lessonHours);
    const rateNum = parseFloat(lessonRate);
    if (isNaN(hoursNum) || hoursNum <= 0) {
      Alert.alert('Uyarı', 'Lütfen geçerli bir süre seçin');
      return;
    }
    if (isNaN(rateNum) || rateNum < 0) {
      Alert.alert('Uyarı', 'Lütfen geçerli bir ücret girin');
      return;
    }

    setSubmitting(true);
    try {
      if (editingLesson) {
        // Güncelle
        const { error } = await supabase
          .from('lessons')
          .update({
            student_id: selectedStudent.id,
            lesson_date: validLessonDate,
            hours: hoursNum,
            hourly_rate: rateNum,
            notes: lessonNotes.trim() || null,
          })
          .eq('id', editingLesson.id);
        if (error) throw error;
        Alert.alert('Başarılı ✨', 'Ders kaydı güncellendi');
      } else {
        // Yeni Ekle
        const { error } = await supabase
          .from('lessons')
          .insert({
            user_id: session?.user?.id,
            student_id: selectedStudent.id,
            lesson_date: validLessonDate,
            hours: hoursNum,
            hourly_rate: rateNum,
            notes: lessonNotes.trim() || null,
          });
        if (error) throw error;
        Alert.alert('Başarılı 🎉', 'Yeni ders kaydedildi');
      }
      setLessonModalVisible(false);
      fetchData();
    } catch (err: any) {
      Alert.alert('Hata', err.message || 'Kayıt işlemi başarısız');
    } finally {
      setSubmitting(false);
    }
  };

  // Dersi Sil
  const executeDeleteLesson = async (lesson: Lesson) => {
    try {
      console.log('--- DERS SİLME BAŞLADI ---');
      console.log('Silinecek Ders ID:', lesson.id);
      console.log('Oturum Açık Kullanıcı ID:', session?.user?.id);

      const { data, error } = await supabase
        .from('lessons')
        .delete()
        .eq('id', lesson.id)
        .select();

      console.log('Supabase Delete Yanıtı:', { data, error });

      if (error) {
        console.error('Silme Hatası Detayı:', error);
        Alert.alert('Silme Hatası', `${error.message} (${error.code || ''})`);
        return;
      }

      if (!data || data.length === 0) {
        console.warn('Silinen satır sayısı 0! RLS engelliyor olabilir.');
        Alert.alert('Uyarı', 'Kayıt silinemedi (Yetki hatası veya kayıt bulunamadı).');
        return;
      }

      console.log('Ders başarıyla silindi!');
      Alert.alert('Silindi 🗑️', 'Ders kaydı başarıyla silindi.');
      fetchData();
    } catch (err: any) {
      console.error('Beklenmeyen Silme Hatası:', err);
      Alert.alert('Hata', err.message || 'Ders silinirken beklenmeyen bir hata oluştu');
    }
  };

  const handleDeleteLesson = (lesson: Lesson) => {
    // Web tarayıcısında window.confirm, mobilde Alert.alert
    if (typeof window !== 'undefined' && window.confirm) {
      const confirmed = window.confirm(
        `${lesson.students?.name || 'Öğrenci'} - ${lesson.lesson_date} dersini silmek istediğinize emin misiniz?`
      );
      if (confirmed) {
        executeDeleteLesson(lesson);
      }
    } else {
      Alert.alert(
        'Dersi Sil',
        `${lesson.students?.name || 'Öğrenci'} - ${lesson.lesson_date} dersini silmek istediğinize emin misiniz?`,
        [
          { text: 'Vazgeç', style: 'cancel' },
          {
            text: 'Sil',
            style: 'destructive',
            onPress: () => executeDeleteLesson(lesson),
          },
        ]
      );
    }
  };

  // Öğrenci Düzenleme Aç
  const openEditStudent = (s: Student) => {
    setEditingStudent(s);
    setStudentName(s.name);
    setStudentRate(String(s.hourly_rate));
    setStudentSource(s.source || 'Elden');
    setStudentColor(s.color || '#3B82F6');
    setStudentIsActive(s.is_active);
    setStudentModalVisible(true);
  };

  // Öğrenci Kaydet
  const handleSaveStudent = async () => {
    if (!studentName.trim()) {
      Alert.alert('Uyarı', 'Öğrenci adı boş bırakılamaz');
      return;
    }
    setSubmitting(true);
    try {
      if (editingStudent) {
        const { error } = await supabase
          .from('students')
          .update({
            name: studentName.trim(),
            hourly_rate: parseFloat(studentRate) || 1000,
            color: studentColor,
            source: studentSource,
            is_active: studentIsActive,
          })
          .eq('id', editingStudent.id);
        if (error) throw error;
        Alert.alert('Başarılı', 'Öğrenci bilgileri güncellendi');
      } else {
        const { error } = await supabase
          .from('students')
          .insert({
            user_id: session?.user?.id,
            name: studentName.trim(),
            hourly_rate: parseFloat(studentRate) || 1000,
            currency: 'TL',
            color: studentColor,
            source: studentSource,
            is_active: studentIsActive,
          });
        if (error) throw error;
        Alert.alert('Başarılı 🎉', 'Yeni öğrenci eklendi');
      }
      setStudentModalVisible(false);
      fetchData();
    } catch (err: any) {
      Alert.alert('Hata', err.message || 'Öğrenci kaydedilemedi');
    } finally {
      setSubmitting(false);
    }
  };

  // Hızlı Aktif/Pasif Değiştir
  const toggleStudentStatus = async (s: Student) => {
    try {
      const { error } = await supabase
        .from('students')
        .update({ is_active: !s.is_active })
        .eq('id', s.id);
      if (error) throw error;
      fetchData();
    } catch (err: any) {
      Alert.alert('Hata', err.message);
    }
  };

  // Ana Dönem Değiştir (Yıl geçişi destekli: Aralık 2026 -> Ocak 2027)
  const changeSelectedMonthBy = (delta: number) => {
    const next = shiftMonthYear(selectedMonth, selectedYear, delta);
    setSelectedMonth(next.month);
    setSelectedYear(next.year);
    setSelectedDateFilter(null);
    setIsCalendarOpen(false);
  };

  // Öğrenci Karne Modalını Aç
  const openStudentDetail = (student: Student) => {
    setDetailPeriodScope('month');
    setDetailMonth(selectedMonth);
    setDetailYear(selectedYear);
    setDetailStudent(student);
  };

  const changeDetailMonthBy = (delta: number) => {
    const next = shiftMonthYear(detailMonth, detailYear, delta);
    setDetailPeriodScope('month');
    setDetailMonth(next.month);
    setDetailYear(next.year);
  };

  // Ödeme Modalını Aç (Yeni)
  const openNewPaymentModal = (preselectedStudent?: Student | null, suggestedAmount?: number) => {
    setEditingPayment(null);
    setPaymentStudent(preselectedStudent || null);
    setPaymentStudentSearch('');
    setIsPaymentDropdownOpen(false);
    setPaymentPayerName('');
    setPaymentAmount(suggestedAmount && suggestedAmount > 0 ? String(Math.round(suggestedAmount)) : '');
    setPaymentDate(getSmartDefaultDate());
    setPaymentMethod('Nakit');
    setPaymentNotes('');
    setPaymentError(null);
    setPaymentModalVisible(true);
  };

  // Ödeme Modalını Aç (Düzenle)
  const openEditPaymentModal = (payment: Payment) => {
    setEditingPayment(payment);
    const linkedStudent = payment.student_id
      ? students.find(s => s.id === payment.student_id) || payment.students || null
      : null;
    setPaymentStudent(linkedStudent);
    setPaymentStudentSearch('');
    setIsPaymentDropdownOpen(false);
    setPaymentPayerName(payment.payer_name || '');
    setPaymentAmount(String(payment.amount));
    setPaymentDate(payment.payment_date);
    setPaymentMethod(payment.payment_method || 'Nakit');
    setPaymentNotes(payment.notes || '');
    setPaymentError(null);
    setPaymentModalVisible(true);
  };

  // Ödeme Kaydet (Ekle veya Güncelle)
  const handleSavePayment = async () => {
    setPaymentError(null);

    if (paymentsTableMissing) {
      const msg =
        'Ödemeler tablosu henüz Supabase veritabanında oluşturulmamış. supabase/payments.sql dosyasını Supabase SQL Editor üzerinden çalıştırın.';
      setPaymentError(msg);
      Alert.alert('Tablo Eksik', msg);
      return;
    }

    const amountNum = parseFloat(paymentAmount.replace(',', '.'));
    if (isNaN(amountNum) || amountNum <= 0) {
      const msg = 'Lütfen geçerli bir ödeme tutarı girin.';
      setPaymentError(msg);
      Alert.alert('Uyarı', msg);
      return;
    }
    if (!paymentStudent && !paymentPayerName.trim() && !paymentNotes.trim()) {
      const msg = 'Lütfen bir öğrenci seçin ya da kimden/açıklama bilgisi yazın.';
      setPaymentError(msg);
      Alert.alert('Uyarı', msg);
      return;
    }

    const validPaymentDate = normalizeAndValidateDate(paymentDate);
    if (!validPaymentDate) {
      const msg = 'Lütfen geçerli bir ödeme tarihi seçin (YYYY-AA-GG).';
      setPaymentError(msg);
      Alert.alert('Uyarı', msg);
      return;
    }

    setSubmitting(true);
    try {
      const payerTrimmed = paymentPayerName.trim();
      const notesTrimmed = paymentNotes.trim();
      const fullPayload = {
        student_id: paymentStudent ? paymentStudent.id : null,
        payer_name: payerTrimmed || null,
        amount: amountNum,
        payment_date: validPaymentDate,
        payment_method: paymentMethod,
        notes: notesTrimmed || null,
      };

      const saveRow = async (payloadToSave: Record<string, any>) => {
        if (editingPayment) {
          return supabase
            .from('payments')
            .update(payloadToSave)
            .eq('id', editingPayment.id);
        }
        return supabase
          .from('payments')
          .insert({
            user_id: session?.user?.id,
            ...payloadToSave,
          });
      };

      let { error } = await saveRow(fullPayload);

      // Eğer Supabase'de mevcut payments tablosunda payer_name kolonu henüz eklenmediyse (PGRST204)
      // payer_name bilgisini notlara ekleyerek otomatik yedek kayıt yap
      if (
        error &&
        (error.code === 'PGRST204' ||
          (error.message || '').toLowerCase().includes('payer_name'))
      ) {
        const mergedNotes = payerTrimmed
          ? notesTrimmed
            ? `${payerTrimmed} — ${notesTrimmed}`
            : payerTrimmed
          : notesTrimmed || null;
        const legacyPayload = {
          student_id: fullPayload.student_id,
          amount: fullPayload.amount,
          payment_date: fullPayload.payment_date,
          payment_method: fullPayload.payment_method,
          notes: mergedNotes,
        };
        const retryRes = await saveRow(legacyPayload);
        error = retryRes.error;
      }

      if (error) {
        // student_id NOT NULL kısıtı varsa (eski tabloda ALTER TABLE çalıştırılmamışsa)
        if (
          error.code === '23502' &&
          (error.message || '').toLowerCase().includes('student_id')
        ) {
          const msg =
            'Öğrenci seçmeden serbest ödeme kaydetmek için Supabase SQL Editor\'de güncel supabase/payments.sql kodunu çalıştırın (veya yukarıdan bir öğrenci seçin).';
          setPaymentError(msg);
          Alert.alert('Veritabanı Güncellemesi Gerekli', msg);
          return;
        }
        throw error;
      }

      setPaymentModalVisible(false);
      Alert.alert(
        editingPayment ? 'Başarılı ✨' : 'Başarılı 💰',
        editingPayment ? 'Ödeme kaydı güncellendi' : 'Ödeme kaydedildi'
      );
      fetchData();
    } catch (err: any) {
      const msg = err.message || 'Ödeme kaydedilemedi';
      setPaymentError(msg);
      Alert.alert('Hata', msg);
    } finally {
      setSubmitting(false);
    }
  };

  // Ödeme Sil
  const executeDeletePayment = async (payment: Payment) => {
    try {
      const { data, error } = await supabase
        .from('payments')
        .delete()
        .eq('id', payment.id)
        .select();

      if (error) {
        Alert.alert('Silme Hatası', `${error.message} (${error.code || ''})`);
        return;
      }
      if (!data || data.length === 0) {
        Alert.alert('Uyarı', 'Ödeme kaydı silinemedi (yetki hatası veya kayıt bulunamadı).');
        return;
      }
      Alert.alert('Silindi 🗑️', 'Ödeme kaydı silindi.');
      fetchData();
    } catch (err: any) {
      Alert.alert('Hata', err.message || 'Ödeme silinirken hata oluştu');
    }
  };

  const handleDeletePayment = (payment: Payment) => {
    const label = payment.students?.name || payment.payer_name || 'Genel Ödeme';
    const message = `${label} - ${Number(payment.amount).toLocaleString('tr-TR')} TL (${payment.payment_date}) ödeme kaydını silmek istediğinize emin misiniz?`;
    if (typeof window !== 'undefined' && window.confirm) {
      if (window.confirm(message)) {
        executeDeletePayment(payment);
      }
    } else {
      Alert.alert('Ödemeyi Sil', message, [
        { text: 'Vazgeç', style: 'cancel' },
        { text: 'Sil', style: 'destructive', onPress: () => executeDeletePayment(payment) },
      ]);
    }
  };

  // Ay İstatistikleri
  const monthTotalIncome = monthLessons.reduce((acc, l) => acc + getLessonTotal(l.hours, l.hourly_rate), 0);
  const monthTotalMinutes = monthLessons.reduce((acc, l) => acc + getLessonMinutes(l.hours), 0);

  // Seçili aya ait ödemeler
  const monthPayments = useMemo(() => {
    const monthStr = selectedMonth < 10 ? `0${selectedMonth}` : `${selectedMonth}`;
    const prefix = `${selectedYear}-${monthStr}`;
    return allPayments.filter(p => p.payment_date && p.payment_date.startsWith(prefix));
  }, [allPayments, selectedMonth, selectedYear]);

  const monthPaymentsTotal = useMemo(
    () => monthPayments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0),
    [monthPayments]
  );

  // Ödeme Defteri listesi (aylık / tümü + arama filtresi)
  const displayedPayments = useMemo(() => {
    const base = paymentsPeriodScope === 'month' ? monthPayments : allPayments;
    const q = paymentSearchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(p => {
      const sName = (p.students?.name || '').toLowerCase();
      const payer = (p.payer_name || '').toLowerCase();
      const note = (p.notes || '').toLowerCase();
      const method = (p.payment_method || '').toLowerCase();
      const date = (p.payment_date || '').toLowerCase();
      return sName.includes(q) || payer.includes(q) || note.includes(q) || method.includes(q) || date.includes(q);
    });
  }, [paymentsPeriodScope, monthPayments, allPayments, paymentSearchQuery]);

  // Öğrenci Bazlı Bakiye Hesabı (Hakediş - Alınan Ödeme)
  const studentBalances = useMemo(() => {
    const scopedLessons = balancesPeriodScope === 'month' ? monthLessons : allLessons;
    const scopedPayments = balancesPeriodScope === 'month' ? monthPayments : allPayments;

    const map: {
      [studentId: string]: {
        student: Student;
        lessonCount: number;
        totalMinutes: number;
        totalIncome: number;
        totalPaid: number;
        balance: number;
      };
    } = {};

    const ensureEntry = (studentId: string, fallbackStudent?: Student | null) => {
      if (!map[studentId]) {
        const found = students.find(s => s.id === studentId) || fallbackStudent;
        if (!found) return null;
        map[studentId] = {
          student: found,
          lessonCount: 0,
          totalMinutes: 0,
          totalIncome: 0,
          totalPaid: 0,
          balance: 0,
        };
      }
      return map[studentId];
    };

    scopedLessons.forEach(l => {
      const entry = ensureEntry(l.student_id, l.students);
      if (!entry) return;
      entry.lessonCount += 1;
      entry.totalMinutes += getLessonMinutes(l.hours);
      entry.totalIncome += getLessonTotal(l.hours, l.hourly_rate);
    });

    scopedPayments.forEach(p => {
      if (!p.student_id) return;
      const entry = ensureEntry(p.student_id, p.students);
      if (!entry) return;
      entry.totalPaid += Number(p.amount) || 0;
    });

    return Object.values(map)
      .map(item => ({
        ...item,
        balance: item.totalIncome - item.totalPaid,
      }))
      .sort((a, b) => b.balance - a.balance || b.totalIncome - a.totalIncome);
  }, [balancesPeriodScope, monthLessons, allLessons, monthPayments, allPayments, students]);

  // Ay Seçici Popup için seçili yıldaki aylık ders sayıları
  const lessonCountsForPickerYear = useMemo(() => {
    const counts: { [monthNum: number]: number } = {};
    const yearPrefix = `${pickerYear}-`;
    allLessons.forEach(l => {
      if (l.lesson_date && l.lesson_date.startsWith(yearPrefix)) {
        const mNum = parseInt(l.lesson_date.slice(5, 7), 10);
        if (!isNaN(mNum)) {
          counts[mNum] = (counts[mNum] || 0) + 1;
        }
      }
    });
    return counts;
  }, [allLessons, pickerYear]);

  // Öğrenci Karne Modalı verileri (Bağımsız Ay/Yıl geçişi + Gün gün ders dökümü + ödemeler)
  const detailStudentData = useMemo(() => {
    if (!detailStudent) return null;

    const allStudentLessons = allLessons.filter(l => l.student_id === detailStudent.id);
    const allStudentPayments = allPayments.filter(p => p.student_id === detailStudent.id);

    const detailPrefix = `${detailYear}-${String(detailMonth).padStart(2, '0')}`;

    const studentLessons = (
      detailPeriodScope === 'month'
        ? allStudentLessons.filter(l => l.lesson_date && l.lesson_date.startsWith(detailPrefix))
        : allStudentLessons
    ).sort((a, b) => a.lesson_date.localeCompare(b.lesson_date));

    const studentPayments = (
      detailPeriodScope === 'month'
        ? allStudentPayments.filter(p => p.payment_date && p.payment_date.startsWith(detailPrefix))
        : allStudentPayments
    ).sort((a, b) => b.payment_date.localeCompare(a.payment_date));

    // Öğrencinin ders yaptığı tüm ayların hızlı özet şeridi (Kas '26 • 6 ders, Ara '26 • 3 ders, Oca '27...)
    const monthSummaryMap: {
      [ym: string]: { year: number; month: number; count: number };
    } = {};
    allStudentLessons.forEach(l => {
      if (!l.lesson_date || l.lesson_date.length < 7) return;
      const ym = l.lesson_date.slice(0, 7);
      if (!monthSummaryMap[ym]) {
        monthSummaryMap[ym] = {
          year: parseInt(ym.slice(0, 4), 10),
          month: parseInt(ym.slice(5, 7), 10),
          count: 0,
        };
      }
      monthSummaryMap[ym].count += 1;
    });
    const monthlySummaryPills = Object.entries(monthSummaryMap)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([ym, info]) => ({ ym, ...info }));

    // Gün bazında grupla (aynı günde 1 veya birden fazla ders varsa net görünsün)
    const dayMap: {
      [dateStr: string]: {
        dateStr: string;
        lessons: Lesson[];
        totalMinutes: number;
        totalIncome: number;
      };
    } = {};

    studentLessons.forEach(l => {
      if (!dayMap[l.lesson_date]) {
        dayMap[l.lesson_date] = {
          dateStr: l.lesson_date,
          lessons: [],
          totalMinutes: 0,
          totalIncome: 0,
        };
      }
      dayMap[l.lesson_date].lessons.push(l);
      dayMap[l.lesson_date].totalMinutes += getLessonMinutes(l.hours);
      dayMap[l.lesson_date].totalIncome += getLessonTotal(l.hours, l.hourly_rate);
    });

    const groupedDays = Object.values(dayMap).sort((a, b) => a.dateStr.localeCompare(b.dateStr));
    const totalMinutes = studentLessons.reduce((acc, l) => acc + getLessonMinutes(l.hours), 0);
    const totalIncome = studentLessons.reduce((acc, l) => acc + getLessonTotal(l.hours, l.hourly_rate), 0);
    const totalPaid = studentPayments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0);

    // Kümülatif (tüm zamanlar) bakiye de hesapla ki aylık bakarken genel durumu da görebilsin
    const allTimeIncome = allStudentLessons.reduce((acc, l) => acc + getLessonTotal(l.hours, l.hourly_rate), 0);
    const allTimePaid = allStudentPayments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0);

    return {
      lessons: studentLessons,
      groupedDays,
      payments: studentPayments,
      monthlySummaryPills,
      totalLessons: studentLessons.length,
      totalMinutes,
      totalIncome,
      totalPaid,
      balance: totalIncome - totalPaid,
      allTimeBalance: allTimeIncome - allTimePaid,
    };
  }, [detailStudent, detailPeriodScope, detailMonth, detailYear, allLessons, allPayments]);

  // Tek Öğrenci Ders & Ödeme Dökümünü WhatsApp Mesajı Olarak Kopyala
  const handleCopyStudentDetail = async () => {
    if (!detailStudent || !detailStudentData) return;
    if (detailStudentData.totalLessons === 0 && detailStudentData.payments.length === 0) {
      Alert.alert('Bilgi', 'Bu dönemde kopyalanacak ders veya ödeme kaydı bulunmuyor.');
      return;
    }

    const periodTitle =
      detailPeriodScope === 'month'
        ? `${MONTH_NAMES[detailMonth - 1]} ${detailYear}`
        : 'Tüm Zamanlar';

    let msg = `📅 *${periodTitle} - ${detailStudent.name} Ders Dökümü*\n\n`;

    detailStudentData.groupedDays.forEach(day => {
      const lessonCountNote = day.lessons.length > 1 ? ` (${day.lessons.length} ders)` : '';
      msg += `• ${formatTurkishDateWithDay(day.dateStr, detailPeriodScope === 'all')}${lessonCountNote}: ${formatMinutes(day.totalMinutes, false)} — ${day.totalIncome.toLocaleString('tr-TR')} TL\n`;
    });

    msg += `\n*Toplam:* ${detailStudentData.totalLessons} ders (${formatMinutes(detailStudentData.totalMinutes, false)})`;
    msg += `\n*Hakediş:* ${detailStudentData.totalIncome.toLocaleString('tr-TR')} TL`;

    if (detailStudentData.totalPaid > 0) {
      msg += `\n*Ödenen:* ${detailStudentData.totalPaid.toLocaleString('tr-TR')} TL`;
      msg += `\n*Kalan Bakiye:* ${detailStudentData.balance.toLocaleString('tr-TR')} TL`;
    }

    await Clipboard.setStringAsync(msg);
    Alert.alert(
      'Kopyalandı! 📋✨',
      `${detailStudent.name} için ${periodTitle} gün gün ders dökümü panoya kopyalandı.`
    );
  };

  // Öğrenci bazlı bu ayki dağılım
  const studentBreakdown = useMemo(() => {
    const map: { [name: string]: { studentId: string; minutes: number; income: number; color: string; count: number } } = {};
    monthLessons.forEach(l => {
      const name = l.students?.name || 'Bilinmiyor';
      if (!map[name]) {
        map[name] = {
          studentId: l.student_id,
          minutes: 0,
          income: 0,
          color: l.students?.color || '#3B82F6',
          count: 0,
        };
      }
      map[name].minutes += getLessonMinutes(l.hours);
      map[name].income += getLessonTotal(l.hours, l.hourly_rate);
      map[name].count += 1;
    });
    return Object.entries(map).sort((a, b) => b[1].income - a[1].income);
  }, [monthLessons]);

  // Kaynak (Source) bazlı bu ayki dağılım (Elden, Kurs, Kozman vb.)
  const sourceBreakdown = useMemo(() => {
    const map: { [source: string]: { minutes: number; income: number; count: number; color: string } } = {};
    const sourceColors: { [key: string]: string } = {
      'Elden': '#10B981', // Yeşil
      'Kozman': '#6366F1', // İndigo / Mor
      'Kurs': '#F59E0B',   // Turuncu
      'Diğer': '#64748B'
    };

    monthLessons.forEach(l => {
      const src = l.students?.source || 'Elden';
      if (!map[src]) {
        map[src] = {
          minutes: 0,
          income: 0,
          count: 0,
          color: sourceColors[src] || '#8B5CF6'
        };
      }
      map[src].minutes += getLessonMinutes(l.hours);
      map[src].income += getLessonTotal(l.hours, l.hourly_rate);
      map[src].count += 1;
    });
    return Object.entries(map).sort((a, b) => b[1].income - a[1].income);
  }, [monthLessons]);

  // Hesabı ve Tüm Verileri Sil (Apple App Store Zorunluluğu)
  const handleDeleteAccount = () => {
    Alert.alert(
      'Hesabımı Sil',
      'Hesabınızı ve eklediğiniz TÜM öğrencileri, ders kayıtlarını kalıcı olarak silmek istediğinize emin misiniz? Bu işlem GERİ ALINAMAZ!',
      [
        { text: 'Vazgeç', style: 'cancel' },
        {
          text: 'Evet, Her Şeyi Sil',
          style: 'destructive',
          onPress: async () => {
            if (!session?.user?.id) return;
            try {
              setLoading(true);
              // 1. Kullanıcının tüm ödemelerini sil (tablo mevcutsa)
              await supabase.from('payments').delete().eq('user_id', session.user.id);
              // 2. Kullanıcının tüm derslerini sil
              await supabase.from('lessons').delete().eq('user_id', session.user.id);
              // 3. Kullanıcının tüm öğrencilerini sil
              await supabase.from('students').delete().eq('user_id', session.user.id);
              // 3. Kullanıcının oturumunu kapat
              await supabase.auth.signOut();
              Alert.alert('Hesap Silindi', 'Tüm verileriniz ve hesabınız başarıyla silindi.');
            } catch (err: any) {
              Alert.alert('Hata', err.message || 'Hesap silinirken bir hata oluştu');
            } finally {
              setLoading(false);
            }
          },
        },
      ]
    );
  };

  // Çıkış Yap
  const handleLogout = () => {
    Alert.alert('Çıkış Yap', 'Hesabınızdan çıkmak istediğinize emin misiniz?', [
      { text: 'Vazgeç', style: 'cancel' },
      {
        text: 'Çıkış Yap',
        style: 'destructive',
        onPress: async () => {
          await supabase.auth.signOut();
        },
      },
    ]);
  };

  // Öğrenci filtreleme
  const displayedStudents = useMemo(() => {
    if (studentFilter === 'active') return students.filter(s => s.is_active);
    if (studentFilter === 'passive') return students.filter(s => !s.is_active);
    return students;
  }, [students, studentFilter]);

  if (authLoading) {
    return (
      <View style={styles.centerContainer}>
        <ActivityIndicator size="large" color="#4F46E5" />
      </View>
    );
  }

  // Kullanıcı giriş yapmamışsa Login/Signup ekranını göster
  if (!session) {
    return <AuthScreen onSuccess={() => {}} />;
  }

  return (
    <SafeAreaView style={[styles.container, isDarkMode && { backgroundColor: '#0F172A' }]}>
      <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />

      {/* ÜST HEADER */}
      <View style={[styles.header, isDarkMode && { backgroundColor: '#1E293B', borderBottomColor: '#334155' }]}>
        <View>
          <Text style={[styles.headerSubtitle, isDarkMode && { color: '#818CF8' }]}>
            {session.user.user_metadata?.full_name || 'ÖĞRETMEN ASİSTANI'}
          </Text>

          {/* AY VE YIL SEÇİCİ (< Aralık 2026 ▾ >) */}
          <View style={styles.headerMonthRow}>
            <TouchableOpacity
              style={[styles.headerMonthStepBtn, isDarkMode && { backgroundColor: '#334155' }]}
              onPress={() => changeSelectedMonthBy(-1)}
              activeOpacity={0.7}
            >
              <Ionicons name="chevron-back" size={16} color={isDarkMode ? '#CBD5E1' : '#475569'} />
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.headerMonthSelector}
              onPress={() => {
                setPickerYear(selectedYear);
                setIsMonthPickerOpen(true);
              }}
              activeOpacity={0.7}
            >
              <Text style={[styles.headerTitle, isDarkMode && { color: '#F8FAFC' }]}>
                {MONTH_NAMES[selectedMonth - 1]} {selectedYear}
              </Text>
              <Ionicons
                name="chevron-down"
                size={16}
                color={isDarkMode ? '#818CF8' : '#4F46E5'}
                style={{ marginLeft: 3, marginTop: 2 }}
              />
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.headerMonthStepBtn, isDarkMode && { backgroundColor: '#334155' }]}
              onPress={() => changeSelectedMonthBy(1)}
              activeOpacity={0.7}
            >
              <Ionicons name="chevron-forward" size={16} color={isDarkMode ? '#CBD5E1' : '#475569'} />
            </TouchableOpacity>
          </View>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <TouchableOpacity
            style={[styles.themeToggleBtn, isDarkMode && styles.themeToggleBtnDark]}
            onPress={() => setIsDarkMode(!isDarkMode)}
            activeOpacity={0.8}
          >
            <Ionicons
              name={isDarkMode ? 'sunny' : 'moon'}
              size={18}
              color={isDarkMode ? '#F59E0B' : '#4F46E5'}
            />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.addBtn}
            onPress={() => openNewLessonModal()}
            activeOpacity={0.8}
          >
            <Ionicons name="add" size={22} color="#FFFFFF" />
            <Text style={styles.addBtnText}>Ders Yaz</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.logoutBtn, isDarkMode && { backgroundColor: '#334155' }]}
            onPress={handleLogout}
            activeOpacity={0.8}
          >
            <Ionicons name="log-out-outline" size={20} color={isDarkMode ? '#F87171' : '#4F46E5'} />
          </TouchableOpacity>
        </View>
      </View>

      {loading ? (
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color="#4F46E5" />
          <Text style={styles.loadingText}>Veriler eşitleniyor...</Text>
        </View>
      ) : (
        <View style={{ flex: 1 }}>
          {/* TAB 1: DERSLER & TAKVİM */}
          {activeTab === 'lessons' && (
            <FlatList
              data={filteredLessons}
              keyExtractor={(item) => item.id}
              refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
              contentContainerStyle={{ padding: 16, paddingBottom: 100 }}
              ListHeaderComponent={
                <View>
                  {/* Aylık Özet Kartı */}
                  <View style={[styles.summaryCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
                    <View style={styles.summaryItem}>
                      <Text style={[styles.summaryLabel, isDarkMode && { color: '#94A3B8' }]}>Ders Sayısı</Text>
                      <Text style={[styles.summaryValue, isDarkMode && { color: '#F8FAFC' }]}>{monthLessons.length} Ders</Text>
                    </View>
                    <View style={[styles.divider, isDarkMode && { backgroundColor: '#334155' }]} />
                    <View style={styles.summaryItem}>
                      <Text style={[styles.summaryLabel, isDarkMode && { color: '#94A3B8' }]}>Toplam Süre</Text>
                      <Text style={[styles.summaryValue, isDarkMode && { color: '#F8FAFC' }]}>
                        {formatMinutes(monthTotalMinutes, true)}
                      </Text>
                    </View>
                    <View style={[styles.divider, isDarkMode && { backgroundColor: '#334155' }]} />
                    <View style={styles.summaryItem}>
                      <Text style={[styles.summaryLabel, isDarkMode && { color: '#94A3B8' }]}>Hakediş</Text>
                      <Text style={[styles.summaryValue, { color: '#10B981' }]}>
                        {monthTotalIncome.toLocaleString('tr-TR')} TL
                      </Text>
                    </View>
                  </View>

                  {/* Günlük Takvim Kontrol Barı + Açılır/Kapanır 7x5 Mini Takvim */}
                  <View style={styles.dateFilterContainer}>
                    <View style={styles.calendarControlRow}>
                      {/* Tek Tıkla Tüm Ay */}
                      <TouchableOpacity
                        style={[
                          styles.allMonthChip,
                          isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                          !selectedDateFilter && styles.allMonthChipActive,
                        ]}
                        onPress={() => {
                          setSelectedDateFilter(null);
                          setIsCalendarOpen(false);
                        }}
                        activeOpacity={0.75}
                      >
                        <Ionicons
                          name="list-outline"
                          size={15}
                          color={!selectedDateFilter ? '#FFFFFF' : (isDarkMode ? '#CBD5E1' : '#475569')}
                        />
                        <Text
                          style={[
                            styles.allMonthChipText,
                            isDarkMode && { color: '#CBD5E1' },
                            !selectedDateFilter && styles.allMonthChipTextActive,
                          ]}
                        >
                          Tüm Ay ({monthLessons.length})
                        </Text>
                      </TouchableOpacity>

                      {/* Gün Seçici + < > Okları */}
                      <View style={styles.calendarRightControls}>
                        {selectedDateFilter && (
                          <TouchableOpacity
                            style={[
                              styles.dayStepBtn,
                              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                              selectedDayNumber === 1 && styles.dayStepBtnDisabled,
                            ]}
                            onPress={() => shiftSelectedDay(-1)}
                            disabled={selectedDayNumber === 1}
                            activeOpacity={0.7}
                          >
                            <Ionicons
                              name="chevron-back"
                              size={16}
                              color={
                                selectedDayNumber === 1
                                  ? (isDarkMode ? '#475569' : '#CBD5E1')
                                  : (isDarkMode ? '#E2E8F0' : '#334155')
                              }
                            />
                          </TouchableOpacity>
                        )}

                        <TouchableOpacity
                          style={[
                            styles.calendarToggleBtn,
                            isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                            (Boolean(selectedDateFilter) || isCalendarOpen) && (
                              isDarkMode
                                ? { backgroundColor: '#312E81', borderColor: '#6366F1' }
                                : styles.calendarToggleBtnActive
                            ),
                          ]}
                          onPress={() => setIsCalendarOpen(prev => !prev)}
                          activeOpacity={0.75}
                        >
                          <Ionicons
                            name="calendar-outline"
                            size={15}
                            color={
                              selectedDateFilter || isCalendarOpen
                                ? (isDarkMode ? '#C7D2FE' : '#4F46E5')
                                : (isDarkMode ? '#CBD5E1' : '#475569')
                            }
                          />
                          <Text
                            style={[
                              styles.calendarToggleText,
                              isDarkMode && { color: '#CBD5E1' },
                              (Boolean(selectedDateFilter) || isCalendarOpen) && (
                                isDarkMode ? { color: '#E0E7FF', fontWeight: '700' } : styles.calendarToggleTextActive
                              ),
                            ]}
                          >
                            {selectedDateFilter ? formatTurkishDate(selectedDateFilter, true) : 'Gün Seç'}
                          </Text>
                          <Ionicons
                            name={isCalendarOpen ? 'chevron-up' : 'chevron-down'}
                            size={14}
                            color={
                              selectedDateFilter || isCalendarOpen
                                ? (isDarkMode ? '#C7D2FE' : '#4F46E5')
                                : (isDarkMode ? '#94A3B8' : '#64748B')
                            }
                          />
                        </TouchableOpacity>

                        {selectedDateFilter && (
                          <TouchableOpacity
                            style={[
                              styles.dayStepBtn,
                              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                              selectedDayNumber === daysCountInSelectedMonth && styles.dayStepBtnDisabled,
                            ]}
                            onPress={() => shiftSelectedDay(1)}
                            disabled={selectedDayNumber === daysCountInSelectedMonth}
                            activeOpacity={0.7}
                          >
                            <Ionicons
                              name="chevron-forward"
                              size={16}
                              color={
                                selectedDayNumber === daysCountInSelectedMonth
                                  ? (isDarkMode ? '#475569' : '#CBD5E1')
                                  : (isDarkMode ? '#E2E8F0' : '#334155')
                              }
                            />
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>

                    {/* Açılır/Kapanır 7x5 Mini Aylık Takvim Grid'i */}
                    {isCalendarOpen && (
                      <View
                        style={[
                          styles.calendarCard,
                          isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                        ]}
                      >
                        {/* Haftanın Günleri Başlığı (Pzt - Paz) */}
                        <View style={styles.calendarWeekRow}>
                          {WEEKDAY_SHORT_NAMES.map(dayName => (
                            <Text
                              key={dayName}
                              style={[styles.calendarWeekdayText, isDarkMode && { color: '#94A3B8' }]}
                            >
                              {dayName}
                            </Text>
                          ))}
                        </View>

                        {/* Gün Hücreleri */}
                        {calendarWeeks.map((week, wIdx) => (
                          <View key={`week-${wIdx}`} style={styles.calendarWeekRow}>
                            {week.map((cell, cIdx) => {
                              if (!cell) {
                                return <View key={`empty-${wIdx}-${cIdx}`} style={styles.calendarCellEmpty} />;
                              }
                              const count = daysInMonthWithLessons[cell.dateStr] || 0;
                              const isSelected = selectedDateFilter === cell.dateStr;
                              const isToday = todayStr === cell.dateStr;
                              return (
                                <TouchableOpacity
                                  key={cell.dateStr}
                                  style={[
                                    styles.calendarDayCell,
                                    count > 0 && (
                                      isDarkMode ? styles.calendarDayCellHasLessonDark : styles.calendarDayCellHasLesson
                                    ),
                                    isToday && !isSelected && (
                                      isDarkMode ? styles.calendarDayCellTodayDark : styles.calendarDayCellToday
                                    ),
                                    isSelected && styles.calendarDayCellSelected,
                                  ]}
                                  onPress={() => {
                                    if (isSelected) {
                                      setSelectedDateFilter(null);
                                    } else {
                                      setSelectedDateFilter(cell.dateStr);
                                    }
                                    setIsCalendarOpen(false);
                                  }}
                                  activeOpacity={0.7}
                                >
                                  <Text
                                    style={[
                                      styles.calendarDayNum,
                                      isDarkMode && { color: '#94A3B8' },
                                      count > 0 && (isDarkMode ? { color: '#F8FAFC', fontWeight: '700' } : { color: '#0F172A', fontWeight: '700' }),
                                      isSelected && styles.calendarDayNumSelected,
                                    ]}
                                  >
                                    {cell.day}
                                  </Text>
                                  {count > 0 ? (
                                    <View
                                      style={[
                                        styles.calendarCountPill,
                                        isDarkMode && { backgroundColor: '#312E81' },
                                        isSelected && styles.calendarCountPillSelected,
                                      ]}
                                    >
                                      <Text
                                        style={[
                                          styles.calendarCountText,
                                          isDarkMode && { color: '#C7D2FE' },
                                          isSelected && styles.calendarCountTextSelected,
                                        ]}
                                      >
                                        {count}
                                      </Text>
                                    </View>
                                  ) : (
                                    <View style={styles.calendarCountPlaceholder} />
                                  )}
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        ))}

                        {/* Alt Kısayol Çubuğu */}
                        <View style={[styles.calendarFooter, isDarkMode && { borderTopColor: '#334155' }]}>
                          <Text style={[styles.calendarLegendText, isDarkMode && { color: '#94A3B8' }]}>
                            {Object.keys(daysInMonthWithLessons).length} günde ders var
                          </Text>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                            {selectedMonth === currentRealDate.getMonth() + 1 &&
                              selectedYear === currentRealDate.getFullYear() && (
                                <TouchableOpacity
                                  onPress={() => {
                                    setSelectedDateFilter(todayStr);
                                    setIsCalendarOpen(false);
                                  }}
                                >
                                  <Text style={[styles.calendarActionLink, isDarkMode && { color: '#818CF8' }]}>
                                    Bugün
                                  </Text>
                                </TouchableOpacity>
                              )}
                            {selectedDateFilter && (
                              <TouchableOpacity
                                onPress={() => {
                                  setSelectedDateFilter(null);
                                  setIsCalendarOpen(false);
                                }}
                              >
                                <Text style={[styles.calendarActionLink, isDarkMode && { color: '#818CF8' }]}>
                                  Tüm Ay
                                </Text>
                              </TouchableOpacity>
                            )}
                            <TouchableOpacity onPress={() => setIsCalendarOpen(false)}>
                              <Text style={[styles.calendarCloseLink, isDarkMode && { color: '#94A3B8' }]}>
                                Kapat
                              </Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      </View>
                    )}

                    {/* Seçili Dönem Başlığı ve Günlük Özet */}
                    <View style={styles.dateFilterHeader}>
                      <Text style={[styles.sectionHeaderTitle, isDarkMode && { color: '#E2E8F0' }]}>
                        {selectedDateFilter
                          ? `📅 ${formatTurkishDate(selectedDateFilter)} Dersleri`
                          : `📅 ${MONTH_NAMES[selectedMonth - 1]} ${selectedYear} Tüm Dersler`}
                      </Text>
                      {selectedDateFilter && filteredLessons.length > 0 && (
                        <Text style={[styles.daySummaryInline, isDarkMode && { color: '#34D399' }]}>
                          {formatMinutes(filteredTotalMinutes, false)} • {filteredTotalIncome.toLocaleString('tr-TR')} TL
                        </Text>
                      )}
                    </View>
                  </View>
                </View>
              }
              renderItem={({ item }) => {
                const sColor = item.students?.color || '#3B82F6';
                const total = getLessonTotal(item.hours, item.hourly_rate);
                const isFortyMin = isFortyMinHours(item.hours);
                return (
                  <View style={[styles.lessonCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
                    <View style={[styles.colorBadge, { backgroundColor: sColor }]} />
                    <View style={{ flex: 1, marginLeft: 12 }}>
                      <Text style={[styles.studentName, isDarkMode && { color: '#F8FAFC' }]}>{item.students?.name || 'Öğrenci'}</Text>
                      <Text style={[styles.lessonDate, isDarkMode && { color: '#94A3B8' }]}>
                        {isFortyMin
                          ? `${item.lesson_date} • 40 dk (Sabit ${item.hourly_rate.toLocaleString('tr-TR')} TL)`
                          : `${item.lesson_date} • ${formatLessonDuration(item.hours)} (${item.hourly_rate.toLocaleString('tr-TR')} TL/saat)`}
                      </Text>
                      {item.notes ? <Text style={[styles.lessonNotes, isDarkMode && { color: '#64748B' }]}>"{item.notes}"</Text> : null}
                    </View>

                    <View style={{ alignItems: 'flex-end', marginRight: 10 }}>
                      <Text style={[styles.lessonPrice, isDarkMode && { color: '#34D399' }]}>+{total.toLocaleString('tr-TR')} TL</Text>
                      <Text style={[styles.sourceTag, isDarkMode && { backgroundColor: '#334155', color: '#CBD5E1' }]}>{item.students?.source || 'Elden'}</Text>
                    </View>

                    {/* Düzenle & Sil Butonları */}
                    <View style={styles.actionButtonsCol}>
                      <TouchableOpacity
                        style={styles.actionIconBtn}
                        onPress={() => openEditLessonModal(item)}
                      >
                        <Ionicons name="pencil" size={16} color={isDarkMode ? '#818CF8' : '#4F46E5'} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.actionIconBtn}
                        onPress={() => handleDeleteLesson(item)}
                      >
                        <Ionicons name="trash-outline" size={16} color="#EF4444" />
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              }}
              ListEmptyComponent={
                <View style={styles.centerContainer}>
                  <Text style={styles.emptyText}>
                    {selectedDateFilter
                      ? `${formatTurkishDate(selectedDateFilter)} tarihinde ders kaydı yok.`
                      : 'Bu dönemde ders kaydı bulunmuyor.'}
                  </Text>
                  {selectedDateFilter && (
                    <TouchableOpacity
                      style={[styles.emptyQuickAddBtn, isDarkMode && { backgroundColor: '#312E81', borderColor: '#6366F1' }]}
                      onPress={() => openNewLessonModal()}
                    >
                      <Ionicons name="add-circle-outline" size={16} color={isDarkMode ? '#C7D2FE' : '#4F46E5'} />
                      <Text style={[styles.emptyQuickAddText, isDarkMode && { color: '#C7D2FE' }]}>
                        {formatTurkishDate(selectedDateFilter)} İçin Ders Yaz
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              }
            />
          )}

          {/* TAB 2: ÖĞRENCİLER (Aktif / Pasif) */}
          {activeTab === 'students' && (
            <View style={{ flex: 1 }}>
              {/* Aktif / Pasif Filtre Tabları */}
              <View style={styles.studentFilterRow}>
                {(['active', 'all', 'passive'] as const).map(tab => (
                  <TouchableOpacity
                    key={tab}
                    style={[
                      styles.studentFilterBtn,
                      isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                      studentFilter === tab && (isDarkMode ? { backgroundColor: '#312E81', borderColor: '#6366F1' } : styles.studentFilterBtnActive),
                    ]}
                    onPress={() => setStudentFilter(tab)}
                  >
                    <Text
                      style={[
                        styles.studentFilterBtnText,
                        isDarkMode && { color: '#94A3B8' },
                        studentFilter === tab && (isDarkMode ? { color: '#C7D2FE' } : styles.studentFilterBtnTextActive),
                      ]}
                    >
                      {tab === 'active' ? '🟢 Aktifler' : tab === 'passive' ? '🔴 Pasifler' : 'Tümü'} (
                      {tab === 'active'
                        ? students.filter(s => s.is_active).length
                        : tab === 'passive'
                        ? students.filter(s => !s.is_active).length
                        : students.length}
                      )
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <FlatList
                data={displayedStudents}
                keyExtractor={(item) => item.id}
                refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
                contentContainerStyle={{ padding: 16, paddingBottom: 100 }}
                ListHeaderComponent={
                  <TouchableOpacity
                    style={[styles.newStudentBtn, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#4F46E5' }]}
                    onPress={() => {
                      setEditingStudent(null);
                      setStudentName('');
                      setStudentRate('1000');
                      setStudentSource('Elden');
                      setStudentColor('#3B82F6');
                      setStudentIsActive(true);
                      setStudentModalVisible(true);
                    }}
                  >
                    <Ionicons name="person-add" size={18} color="#6366F1" />
                    <Text style={[styles.newStudentBtnText, isDarkMode && { color: '#818CF8' }]}>Yeni Öğrenci Ekle</Text>
                  </TouchableOpacity>
                }
                renderItem={({ item }) => (
                  <View style={[styles.studentCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }, !item.is_active && (isDarkMode ? { backgroundColor: '#0F172A', opacity: 0.5 } : styles.passiveCard)]}>
                    <TouchableOpacity
                      style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}
                      onPress={() => openStudentDetail(item)}
                      activeOpacity={0.7}
                    >
                      <View style={[styles.avatar, { backgroundColor: item.color || '#3B82F6' }]}>
                        <Text style={styles.avatarText}>{item.name.charAt(0).toUpperCase()}</Text>
                      </View>

                      <View style={{ flex: 1, marginLeft: 14 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text style={[styles.studentCardName, isDarkMode && { color: '#F8FAFC' }, !item.is_active && { color: '#64748B' }]}>
                            {item.name}
                          </Text>
                          <View
                            style={[
                              styles.statusDot,
                              { backgroundColor: item.is_active ? '#10B981' : '#EF4444' },
                            ]}
                          />
                        </View>
                        <Text style={[styles.studentCardDetail, isDarkMode && { color: '#94A3B8' }]}>
                          {item.hourly_rate} {item.currency} / saat • {item.source} • Karne ›
                        </Text>
                      </View>
                    </TouchableOpacity>

                    {/* Hızlı Ders Ekle & Düzenle */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <TouchableOpacity
                        style={styles.editStudentBtn}
                        onPress={() => openEditStudent(item)}
                      >
                        <Ionicons name="create-outline" size={20} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                      </TouchableOpacity>

                      {item.is_active && (
                        <TouchableOpacity
                          style={styles.quickAddLessonBtn}
                          onPress={() => openNewLessonModal(item)}
                        >
                          <Ionicons name="add-circle" size={28} color="#6366F1" />
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                )}
              />
            </View>
          )}

          {/* TAB 3: ÖDEMELER (Ödeme Defteri & Öğrenci Bakiyeleri) */}
          {activeTab === 'payments' && (
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={{ padding: 16, paddingBottom: 100 }}
              refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
            >
              {/* Tablo Eksik Uyarısı */}
              {paymentsTableMissing && (
                <View style={[styles.tableMissingBanner, isDarkMode && { backgroundColor: '#451A03', borderColor: '#B45309' }]}>
                  <Ionicons name="warning-outline" size={20} color="#F59E0B" />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.tableMissingTitle, isDarkMode && { color: '#FDE68A' }]}>
                      Ödemeler Tablosu Henüz Kurulmamış
                    </Text>
                    <Text style={[styles.tableMissingDesc, isDarkMode && { color: '#FCD34D' }]}>
                      Projedeki supabase/payments.sql dosyasını Supabase SQL Editor içinde çalıştırdıktan sonra sayfayı yenileyin.
                    </Text>
                  </View>
                </View>
              )}

              {/* Aylık Ödeme Özet Kartı */}
              <View style={[styles.summaryCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
                <View style={styles.summaryItem}>
                  <Text style={[styles.summaryLabel, isDarkMode && { color: '#94A3B8' }]}>Bu Ay Alınan</Text>
                  <Text style={[styles.summaryValue, { color: '#10B981' }]}>
                    {monthPaymentsTotal.toLocaleString('tr-TR')} TL
                  </Text>
                </View>
                <View style={[styles.divider, isDarkMode && { backgroundColor: '#334155' }]} />
                <View style={styles.summaryItem}>
                  <Text style={[styles.summaryLabel, isDarkMode && { color: '#94A3B8' }]}>Bu Ay Hakediş</Text>
                  <Text style={[styles.summaryValue, isDarkMode && { color: '#F8FAFC' }]}>
                    {monthTotalIncome.toLocaleString('tr-TR')} TL
                  </Text>
                </View>
                <View style={[styles.divider, isDarkMode && { backgroundColor: '#334155' }]} />
                <View style={styles.summaryItem}>
                  <Text style={[styles.summaryLabel, isDarkMode && { color: '#94A3B8' }]}>Kayıt</Text>
                  <Text style={[styles.summaryValue, isDarkMode && { color: '#F8FAFC' }]}>
                    {monthPayments.length} Adet
                  </Text>
                </View>
              </View>

              {/* Yeni Ödeme Ekle Butonu */}
              <TouchableOpacity
                style={[styles.newPaymentBtn, isDarkMode && { backgroundColor: '#064E3B', borderColor: '#10B981' }]}
                onPress={() => openNewPaymentModal()}
                activeOpacity={0.8}
              >
                <Ionicons name="add-circle-outline" size={20} color={isDarkMode ? '#6EE7B7' : '#059669'} />
                <Text style={[styles.newPaymentBtnText, isDarkMode && { color: '#6EE7B7' }]}>
                  Yeni Ödeme Kaydet
                </Text>
              </TouchableOpacity>

              {/* Alt Sekme Seçici: Ödeme Defteri / Öğrenci Bakiyeleri */}
              <View style={[styles.statsToggleRow, isDarkMode && { backgroundColor: '#1E293B' }]}>
                <TouchableOpacity
                  style={[
                    styles.statsToggleBtn,
                    paymentsViewMode === 'ledger' && (isDarkMode ? { backgroundColor: '#334155' } : styles.statsToggleBtnActive),
                  ]}
                  onPress={() => setPaymentsViewMode('ledger')}
                >
                  <Ionicons
                    name="receipt-outline"
                    size={16}
                    color={paymentsViewMode === 'ledger' ? (isDarkMode ? '#818CF8' : '#4F46E5') : '#64748B'}
                  />
                  <Text
                    style={[
                      styles.statsToggleBtnText,
                      paymentsViewMode === 'ledger' && (isDarkMode ? { color: '#F8FAFC' } : styles.statsToggleBtnTextActive),
                    ]}
                  >
                    Ödeme Defteri ({paymentsPeriodScope === 'month' ? monthPayments.length : allPayments.length})
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.statsToggleBtn,
                    paymentsViewMode === 'balances' && (isDarkMode ? { backgroundColor: '#334155' } : styles.statsToggleBtnActive),
                  ]}
                  onPress={() => setPaymentsViewMode('balances')}
                >
                  <Ionicons
                    name="scale-outline"
                    size={16}
                    color={paymentsViewMode === 'balances' ? (isDarkMode ? '#818CF8' : '#4F46E5') : '#64748B'}
                  />
                  <Text
                    style={[
                      styles.statsToggleBtnText,
                      paymentsViewMode === 'balances' && (isDarkMode ? { color: '#F8FAFC' } : styles.statsToggleBtnTextActive),
                    ]}
                  >
                    Bakiyeler ({studentBalances.length})
                  </Text>
                </TouchableOpacity>
              </View>

              {/* GÖRÜNÜM 1: ÖDEME DEFTERİ */}
              {paymentsViewMode === 'ledger' && (
                <View>
                  {/* Dönem Seçici (Seçili Ay / Tümü) */}
                  <View style={styles.periodPillRow}>
                    <TouchableOpacity
                      style={[
                        styles.periodPill,
                        isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                        paymentsPeriodScope === 'month' && styles.periodPillActive,
                      ]}
                      onPress={() => setPaymentsPeriodScope('month')}
                    >
                      <Text
                        style={[
                          styles.periodPillText,
                          isDarkMode && { color: '#CBD5E1' },
                          paymentsPeriodScope === 'month' && styles.periodPillTextActive,
                        ]}
                      >
                        {MONTH_SHORT_NAMES[selectedMonth - 1]} '{String(selectedYear).slice(-2)} ({monthPayments.length})
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.periodPill,
                        isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                        paymentsPeriodScope === 'all' && styles.periodPillActive,
                      ]}
                      onPress={() => setPaymentsPeriodScope('all')}
                    >
                      <Text
                        style={[
                          styles.periodPillText,
                          isDarkMode && { color: '#CBD5E1' },
                          paymentsPeriodScope === 'all' && styles.periodPillTextActive,
                        ]}
                      >
                        Tüm Ödemeler ({allPayments.length})
                      </Text>
                    </TouchableOpacity>
                  </View>

                  {/* Hızlı Arama */}
                  <View style={[styles.paymentSearchBox, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
                    <Ionicons name="search" size={16} color="#94A3B8" />
                    <TextInput
                      style={[styles.paymentSearchInput, isDarkMode && { color: '#F8FAFC' }]}
                      placeholder="Öğrenci, kimden veya not ara..."
                      placeholderTextColor="#64748B"
                      value={paymentSearchQuery}
                      onChangeText={setPaymentSearchQuery}
                    />
                    {paymentSearchQuery.length > 0 && (
                      <TouchableOpacity onPress={() => setPaymentSearchQuery('')}>
                        <Ionicons name="close-circle" size={16} color="#94A3B8" />
                      </TouchableOpacity>
                    )}
                  </View>

                  {displayedPayments.length === 0 ? (
                    <View style={styles.emptyContainer}>
                      <Text style={styles.emptyText}>
                        {paymentSearchQuery.trim()
                          ? 'Aramanızla eşleşen ödeme kaydı bulunamadı.'
                          : 'Bu dönem için henüz ödeme kaydı bulunmuyor.'}
                      </Text>
                    </View>
                  ) : (
                    displayedPayments.map(p => {
                      const sColor = p.students?.color || '#10B981';
                      const primaryTitle = p.students?.name
                        ? p.payer_name
                          ? `${p.students.name} (${p.payer_name})`
                          : p.students.name
                        : p.payer_name || 'Genel Ödeme';

                      return (
                        <View
                          key={p.id}
                          style={[styles.lessonCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}
                        >
                          <View style={[styles.colorBadge, { backgroundColor: sColor }]} />
                          <View style={{ flex: 1, marginLeft: 12 }}>
                            <Text style={[styles.studentName, isDarkMode && { color: '#F8FAFC' }]}>
                              {primaryTitle}
                            </Text>
                            <Text style={[styles.lessonDate, isDarkMode && { color: '#94A3B8' }]}>
                              {formatTurkishDateWithDay(p.payment_date, paymentsPeriodScope === 'all')} • {p.payment_method || 'Nakit'}
                            </Text>
                            {p.notes ? (
                              <Text style={[styles.lessonNotes, isDarkMode && { color: '#CBD5E1' }]}>
                                "{p.notes}"
                              </Text>
                            ) : null}
                          </View>

                          <View style={{ alignItems: 'flex-end', marginRight: 10 }}>
                            <Text style={[styles.lessonPrice, isDarkMode && { color: '#34D399' }]}>
                              +{Number(p.amount).toLocaleString('tr-TR')} TL
                            </Text>
                            <Text style={[styles.sourceTag, isDarkMode && { backgroundColor: '#334155', color: '#CBD5E1' }]}>
                              {p.payment_method || 'Nakit'}
                            </Text>
                          </View>

                          <View style={styles.actionButtonsCol}>
                            <TouchableOpacity
                              style={styles.actionIconBtn}
                              onPress={() => openEditPaymentModal(p)}
                            >
                              <Ionicons name="pencil" size={16} color={isDarkMode ? '#818CF8' : '#4F46E5'} />
                            </TouchableOpacity>
                            <TouchableOpacity
                              style={styles.actionIconBtn}
                              onPress={() => handleDeletePayment(p)}
                            >
                              <Ionicons name="trash-outline" size={16} color="#EF4444" />
                            </TouchableOpacity>
                          </View>
                        </View>
                      );
                    })
                  )}
                </View>
              )}

              {/* GÖRÜNÜM 2: ÖĞRENCİ BAKİYELERİ (KİM NE KADAR BORÇLU) */}
              {paymentsViewMode === 'balances' && (
                <View>
                  <View style={styles.periodPillRow}>
                    <TouchableOpacity
                      style={[
                        styles.periodPill,
                        isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                        balancesPeriodScope === 'all' && styles.periodPillActive,
                      ]}
                      onPress={() => setBalancesPeriodScope('all')}
                    >
                      <Text
                        style={[
                          styles.periodPillText,
                          isDarkMode && { color: '#CBD5E1' },
                          balancesPeriodScope === 'all' && styles.periodPillTextActive,
                        ]}
                      >
                        Genel Bakiye (Tüm Aylar)
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.periodPill,
                        isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                        balancesPeriodScope === 'month' && styles.periodPillActive,
                      ]}
                      onPress={() => setBalancesPeriodScope('month')}
                    >
                      <Text
                        style={[
                          styles.periodPillText,
                          isDarkMode && { color: '#CBD5E1' },
                          balancesPeriodScope === 'month' && styles.periodPillTextActive,
                        ]}
                      >
                        Sadece {MONTH_SHORT_NAMES[selectedMonth - 1]} '{String(selectedYear).slice(-2)}
                      </Text>
                    </TouchableOpacity>
                  </View>

                  <Text style={[styles.balanceHintText, isDarkMode && { color: '#94A3B8' }]}>
                    Öğrenci kartına dokunarak gün gün ders dökümünü görebilir, sağdan hızlıca ödeme ekleyebilirsin.
                  </Text>

                  {studentBalances.length === 0 ? (
                    <View style={styles.emptyContainer}>
                      <Text style={styles.emptyText}>Henüz bakiye verisi bulunmuyor.</Text>
                    </View>
                  ) : (
                    studentBalances.map(item => {
                      const isOwed = item.balance > 0;
                      const isCredit = item.balance < 0;
                      return (
                        <TouchableOpacity
                          key={item.student.id}
                          style={[styles.balanceCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}
                          onPress={() => openStudentDetail(item.student)}
                          activeOpacity={0.75}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                              <View style={[styles.breakdownDot, { backgroundColor: item.student.color || '#3B82F6' }]} />
                              <View style={{ flex: 1 }}>
                                <Text style={[styles.breakdownName, isDarkMode && { color: '#F8FAFC' }]}>
                                  {item.student.name}
                                </Text>
                                <Text style={[styles.breakdownSub, isDarkMode && { color: '#94A3B8' }]}>
                                  {item.lessonCount} ders • {formatMinutes(item.totalMinutes, false)} • {item.student.source}
                                </Text>
                              </View>
                            </View>

                            <View
                              style={[
                                styles.balancePill,
                                isOwed && (isDarkMode ? { backgroundColor: '#450A0A' } : { backgroundColor: '#FEF2F2' }),
                                !isOwed && !isCredit && (isDarkMode ? { backgroundColor: '#064E3B' } : { backgroundColor: '#ECFDF5' }),
                                isCredit && (isDarkMode ? { backgroundColor: '#1E3A8A' } : { backgroundColor: '#EFF6FF' }),
                              ]}
                            >
                              <Text
                                style={[
                                  styles.balancePillText,
                                  isOwed && { color: isDarkMode ? '#FCA5A5' : '#DC2626' },
                                  !isOwed && !isCredit && { color: isDarkMode ? '#6EE7B7' : '#059669' },
                                  isCredit && { color: isDarkMode ? '#93C5FD' : '#2563EB' },
                                ]}
                              >
                                {isOwed
                                  ? `Kalan: ${item.balance.toLocaleString('tr-TR')} TL`
                                  : isCredit
                                  ? `Avans: ${Math.abs(item.balance).toLocaleString('tr-TR')} TL`
                                  : 'Kapandı'}
                              </Text>
                            </View>
                          </View>

                          <View style={[styles.balanceFooterRow, isDarkMode && { borderTopColor: '#334155' }]}>
                            <Text style={[styles.balanceMetaText, isDarkMode && { color: '#94A3B8' }]}>
                              Hakediş: <Text style={{ fontWeight: '700', color: isDarkMode ? '#E2E8F0' : '#0F172A' }}>{item.totalIncome.toLocaleString('tr-TR')} TL</Text>
                              {'  •  '}
                              Ödenen: <Text style={{ fontWeight: '700', color: '#10B981' }}>{item.totalPaid.toLocaleString('tr-TR')} TL</Text>
                            </Text>

                            <TouchableOpacity
                              style={[styles.quickPayBtn, isDarkMode && { backgroundColor: '#064E3B' }]}
                              onPress={() => openNewPaymentModal(item.student, isOwed ? item.balance : undefined)}
                              activeOpacity={0.75}
                            >
                              <Ionicons name="add" size={14} color={isDarkMode ? '#6EE7B7' : '#059669'} />
                              <Text style={[styles.quickPayBtnText, isDarkMode && { color: '#6EE7B7' }]}>Ödeme Al</Text>
                            </TouchableOpacity>
                          </View>
                        </TouchableOpacity>
                      );
                    })
                  )}
                </View>
              )}
            </ScrollView>
          )}

          {/* TAB 3: ÖZET & DETAYLI AY ANALİZİ */}
          {activeTab === 'stats' && (
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={{ padding: 16, paddingBottom: 100 }}
              refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
            >
              {/* Ay Başlığı */}
              <View style={styles.statsHeaderBox}>
                <Text style={styles.statsMonthTitle}>
                  {MONTH_NAMES[selectedMonth - 1]} {selectedYear} Raporu
                </Text>
                <Text style={styles.statsMonthSub}>Bu ayın ayrıntılı kazanç ve saat dökümü</Text>
              </View>

              {/* 3 Büyük İstatistik Kartı */}
              <View style={styles.statsRow}>
                <View style={[styles.statBoxMini, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }, { borderLeftColor: '#10B981' }]}>
                  <Text style={[styles.statBoxLabelMini, isDarkMode && { color: '#94A3B8' }]}>Aylık Ciro</Text>
                  <Text style={[styles.statBoxValueMini, { color: '#10B981' }]}>
                    {monthTotalIncome.toLocaleString('tr-TR')} TL
                  </Text>
                </View>

                <View style={[styles.statBoxMini, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }, { borderLeftColor: '#6366F1' }]}>
                  <Text style={[styles.statBoxLabelMini, isDarkMode && { color: '#94A3B8' }]}>Toplam Süre</Text>
                  <Text style={[styles.statBoxValueMini, isDarkMode ? { color: '#818CF8' } : { color: '#4F46E5' }]}>
                    {formatMinutes(monthTotalMinutes, true)}
                  </Text>
                </View>
              </View>

              {/* Görünüm Modu Seçici (Öğrenci Bazlı / Kaynak Bazlı) */}
              <View style={[styles.statsToggleRow, isDarkMode && { backgroundColor: '#1E293B' }]}>
                <TouchableOpacity
                  style={[
                    styles.statsToggleBtn,
                    statsViewMode === 'student' && (isDarkMode ? { backgroundColor: '#334155' } : styles.statsToggleBtnActive),
                  ]}
                  onPress={() => setStatsViewMode('student')}
                >
                  <Ionicons
                    name="person"
                    size={16}
                    color={statsViewMode === 'student' ? (isDarkMode ? '#818CF8' : '#4F46E5') : '#64748B'}
                  />
                  <Text
                    style={[
                      styles.statsToggleBtnText,
                      statsViewMode === 'student' && (isDarkMode ? { color: '#F8FAFC' } : styles.statsToggleBtnTextActive),
                    ]}
                  >
                    Öğrenci Bazlı ({studentBreakdown.length})
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.statsToggleBtn,
                    statsViewMode === 'source' && (isDarkMode ? { backgroundColor: '#334155' } : styles.statsToggleBtnActive),
                  ]}
                  onPress={() => setStatsViewMode('source')}
                >
                  <Ionicons
                    name="wallet"
                    size={16}
                    color={statsViewMode === 'source' ? (isDarkMode ? '#818CF8' : '#4F46E5') : '#64748B'}
                  />
                  <Text
                    style={[
                      styles.statsToggleBtnText,
                      statsViewMode === 'source' && (isDarkMode ? { color: '#F8FAFC' } : styles.statsToggleBtnTextActive),
                    ]}
                  >
                    Kaynak Bazlı ({sourceBreakdown.length})
                  </Text>
                </TouchableOpacity>
              </View>

              {/* 1. ÖĞRENCİ BAZLI LİSTE */}
              {statsViewMode === 'student' && (
                <View>
                  <Text style={[styles.sectionHeaderTitle, { marginTop: 12, marginBottom: 10 }, isDarkMode && { color: '#E2E8F0' }]}>
                    👤 Öğrenci Bazlı Hakediş (Günleri görmek için dokun)
                  </Text>

                  {studentBreakdown.length === 0 ? (
                    <View style={styles.emptyContainer}>
                      <Text style={styles.emptyText}>Bu ay için henüz ders kaydı yok.</Text>
                    </View>
                  ) : (
                    studentBreakdown.map(([name, data]) => {
                      const percent = monthTotalIncome > 0 ? ((data.income / monthTotalIncome) * 100).toFixed(0) : 0;
                      const foundStudent = students.find(s => s.id === data.studentId);
                      return (
                        <TouchableOpacity
                          key={name}
                          style={[styles.breakdownCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}
                          onPress={() => {
                            if (foundStudent) {
                              openStudentDetail(foundStudent);
                            }
                          }}
                          activeOpacity={0.75}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                              <View style={[styles.breakdownDot, { backgroundColor: data.color }]} />
                              <Text style={[styles.breakdownName, isDarkMode && { color: '#F8FAFC' }]}>{name}</Text>
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <Text style={[styles.breakdownIncome, isDarkMode && { color: '#34D399' }]}>
                                {data.income.toLocaleString('tr-TR')} TL
                              </Text>
                              <Ionicons name="chevron-forward" size={16} color={isDarkMode ? '#64748B' : '#94A3B8'} />
                            </View>
                          </View>

                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
                            <Text style={[styles.breakdownSub, isDarkMode && { color: '#94A3B8' }]}>
                              {data.count} ders • {formatMinutes(data.minutes, false)}
                            </Text>
                            <Text style={[styles.breakdownPercent, isDarkMode && { color: '#818CF8' }]}>%{percent}</Text>
                          </View>

                          {/* İlerleme Çubuğu */}
                          <View style={[styles.progressBarBg, isDarkMode && { backgroundColor: '#334155' }]}>
                            <View
                              style={[
                                styles.progressBarFill,
                                { width: `${percent}%`, backgroundColor: data.color },
                              ]}
                            />
                          </View>
                        </TouchableOpacity>
                      );
                    })
                  )}
                </View>
              )}

              {/* 2. KAYNAK BAZLI LİSTE (Elden, Kurs, Kozman vb.) */}
              {statsViewMode === 'source' && (
                <View>
                  <Text style={[styles.sectionHeaderTitle, { marginTop: 12, marginBottom: 10 }]}>
                    💳 Kaynak / Kanal Bazlı Dağılım
                  </Text>

                  {sourceBreakdown.length === 0 ? (
                    <View style={styles.emptyContainer}>
                      <Text style={styles.emptyText}>Bu ay için henüz kaynak verisi yok.</Text>
                    </View>
                  ) : (
                    sourceBreakdown.map(([srcName, data]) => {
                      const percent = monthTotalIncome > 0 ? ((data.income / monthTotalIncome) * 100).toFixed(0) : 0;
                      return (
                        <View key={srcName} style={[styles.breakdownCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                              <View style={[styles.breakdownDot, { backgroundColor: data.color }]} />
                              <Text style={[styles.breakdownName, isDarkMode && { color: '#F8FAFC' }]}>{srcName}</Text>
                            </View>
                            <Text style={[styles.breakdownIncome, isDarkMode && { color: '#34D399' }]}>
                              {data.income.toLocaleString('tr-TR')} TL
                            </Text>
                          </View>

                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
                            <Text style={[styles.breakdownSub, isDarkMode && { color: '#94A3B8' }]}>
                              {data.count} ders • {formatMinutes(data.minutes, false)}
                            </Text>
                            <Text style={[styles.breakdownPercent, { color: data.color }]}>%{percent}</Text>
                          </View>

                          {/* İlerleme Çubuğu */}
                          <View style={[styles.progressBarBg, isDarkMode && { backgroundColor: '#334155' }]}>
                            <View
                              style={[
                                styles.progressBarFill,
                                { width: `${percent}%`, backgroundColor: data.color },
                              ]}
                            />
                          </View>

                          {/* WHATSAPP İÇİN DERSLERİ KOPYALA BUTONU */}
                          <TouchableOpacity
                            style={[
                              styles.copySummaryBtn,
                              isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                            ]}
                            onPress={() => handleCopySourceSummary(srcName)}
                            activeOpacity={0.7}
                          >
                            <Ionicons name="copy-outline" size={15} color={isDarkMode ? '#818CF8' : '#4F46E5'} />
                            <Text
                              style={[
                                styles.copySummaryBtnText,
                                isDarkMode && { color: '#C7D2FE' },
                              ]}
                            >
                              {srcName} Derslerini Kopyala (WhatsApp / Mesaj)
                            </Text>
                          </TouchableOpacity>
                        </View>
                      );
                    })
                  )}
                </View>
              )}

              {/* Çıkış Yap Butonu (Hesap Sil yerine sade ve şık profil alanı) */}
              <View style={[styles.accountSettingsCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
                <Text style={[styles.accountSettingsTitle, isDarkMode && { color: '#F8FAFC' }]}>👤 Öğretmen Hesabı</Text>
                <Text style={[styles.accountSettingsSub, isDarkMode && { color: '#94A3B8' }]}>
                  {session?.user?.email}
                </Text>

                <TouchableOpacity
                  style={[styles.simpleLogoutBtn, isDarkMode && { backgroundColor: '#334155' }]}
                  onPress={handleLogout}
                  activeOpacity={0.8}
                >
                  <Ionicons name="log-out-outline" size={18} color={isDarkMode ? '#F87171' : '#EF4444'} />
                  <Text style={[styles.simpleLogoutBtnText, isDarkMode && { color: '#F87171' }]}>Oturumu Kapat</Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          )}
        </View>
      )}

      {/* ALT TAB BAR */}
      <View style={[styles.tabBar, isDarkMode && { backgroundColor: '#1E293B', borderTopColor: '#334155' }]}>
        <TouchableOpacity style={styles.tabItem} onPress={() => setActiveTab('lessons')}>
          <Ionicons
            name={activeTab === 'lessons' ? 'calendar' : 'calendar-outline'}
            size={22}
            color={activeTab === 'lessons' ? (isDarkMode ? '#818CF8' : '#4F46E5') : (isDarkMode ? '#64748B' : '#94A3B8')}
          />
          <Text style={[styles.tabText, isDarkMode && { color: '#64748B' }, activeTab === 'lessons' && (isDarkMode ? { color: '#818CF8' } : styles.tabTextActive)]}>
            Dersler
          </Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.tabItem} onPress={() => setActiveTab('students')}>
          <Ionicons
            name={activeTab === 'students' ? 'people' : 'people-outline'}
            size={22}
            color={activeTab === 'students' ? (isDarkMode ? '#818CF8' : '#4F46E5') : (isDarkMode ? '#64748B' : '#94A3B8')}
          />
          <Text style={[styles.tabText, isDarkMode && { color: '#64748B' }, activeTab === 'students' && (isDarkMode ? { color: '#818CF8' } : styles.tabTextActive)]}>
            Öğrenciler
          </Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.tabItem} onPress={() => setActiveTab('payments')}>
          <Ionicons
            name={activeTab === 'payments' ? 'wallet' : 'wallet-outline'}
            size={22}
            color={activeTab === 'payments' ? (isDarkMode ? '#818CF8' : '#4F46E5') : (isDarkMode ? '#64748B' : '#94A3B8')}
          />
          <Text style={[styles.tabText, isDarkMode && { color: '#64748B' }, activeTab === 'payments' && (isDarkMode ? { color: '#818CF8' } : styles.tabTextActive)]}>
            Ödemeler
          </Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.tabItem} onPress={() => setActiveTab('stats')}>
          <Ionicons
            name={activeTab === 'stats' ? 'pie-chart' : 'pie-chart-outline'}
            size={22}
            color={activeTab === 'stats' ? (isDarkMode ? '#818CF8' : '#4F46E5') : (isDarkMode ? '#64748B' : '#94A3B8')}
          />
          <Text style={[styles.tabText, isDarkMode && { color: '#64748B' }, activeTab === 'stats' && (isDarkMode ? { color: '#818CF8' } : styles.tabTextActive)]}>
            Özet & Detay
          </Text>
        </TouchableOpacity>
      </View>

      {/* MODAL: DERS EKLE / DÜZENLE */}
      <Modal visible={lessonModalVisible} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, isDarkMode && { backgroundColor: '#1E293B' }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, isDarkMode && { color: '#F8FAFC' }]}>
                {editingLesson ? 'Dersi Düzenle ✏️' : 'Yeni Ders Ekle ✨'}
              </Text>
              <TouchableOpacity onPress={() => setLessonModalVisible(false)}>
                <Ionicons name="close" size={24} color={isDarkMode ? '#94A3B8' : '#64748B'} />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            {/* Öğrenci Seçimi (Aramalı Dropdown / Select Menü) */}
            <Text style={[styles.inputLabel, isDarkMode && { color: '#CBD5E1' }]}>Öğrenci Seç:</Text>

            {/* Seçili Öğrenci Kutusu */}
            <TouchableOpacity
              style={[styles.dropdownSelector, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}
              onPress={() => setIsDropdownOpen(!isDropdownOpen)}
            >
              {selectedStudent ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View style={[styles.chipDot, { backgroundColor: selectedStudent.color || '#3B82F6', width: 12, height: 12 }]} />
                  <Text style={[styles.dropdownSelectedText, isDarkMode && { color: '#F8FAFC' }]}>
                    {selectedStudent.name} ({selectedStudent.hourly_rate} TL/saat)
                  </Text>
                </View>
              ) : (
                <Text style={{ color: '#94A3B8', fontSize: 14 }}>Bir öğrenci seçin...</Text>
              )}
              <Ionicons
                name={isDropdownOpen ? 'chevron-up' : 'chevron-down'}
                size={18}
                color={isDarkMode ? '#94A3B8' : '#64748B'}
              />
            </TouchableOpacity>

            {/* Açılır Arama Listesi */}
            {isDropdownOpen && (
              <View style={[styles.dropdownListContainer, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
                {/* Arama Inputu */}
                <View style={[styles.dropdownSearchWrapper, isDarkMode && { backgroundColor: '#1E293B' }]}>
                  <Ionicons name="search" size={16} color="#94A3B8" />
                  <TextInput
                    style={[styles.dropdownSearchInput, isDarkMode && { color: '#F8FAFC' }]}
                    placeholder="Öğrenci ara..."
                    value={studentSearchQuery}
                    onChangeText={setStudentSearchQuery}
                    placeholderTextColor="#64748B"
                    autoFocus
                  />
                  {studentSearchQuery.length > 0 && (
                    <TouchableOpacity onPress={() => setStudentSearchQuery('')}>
                      <Ionicons name="close-circle" size={16} color="#94A3B8" />
                    </TouchableOpacity>
                  )}
                </View>

                {/* Filtrelenmiş Öğrenci Listesi */}
                <ScrollView style={{ maxHeight: 180 }} nestedScrollEnabled>
                  {students
                    .filter(s => s.is_active || (editingLesson && editingLesson.student_id === s.id))
                    .filter(s => s.name.toLowerCase().includes(studentSearchQuery.toLowerCase()))
                    .map((s) => (
                      <TouchableOpacity
                        key={s.id}
                        style={[
                          styles.dropdownItem,
                          isDarkMode && { borderBottomColor: '#1E293B' },
                          selectedStudent?.id === s.id && (isDarkMode ? { backgroundColor: '#312E81' } : styles.dropdownItemActive),
                        ]}
                        onPress={() => {
                          setSelectedStudent(s);
                          setLessonRate(String(s.hourly_rate));
                          setIsDropdownOpen(false);
                          setStudentSearchQuery('');
                        }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <View style={[styles.chipDot, { backgroundColor: s.color || '#3B82F6' }]} />
                          <Text style={[styles.dropdownItemText, isDarkMode && { color: '#E2E8F0' }, selectedStudent?.id === s.id && { fontWeight: '700', color: isDarkMode ? '#818CF8' : '#4F46E5' }]}>
                            {s.name}
                          </Text>
                        </View>
                        <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B' }}>
                          {s.hourly_rate} TL • {s.source}
                        </Text>
                      </TouchableOpacity>
                    ))}
                </ScrollView>
              </View>
            )}

            {/* Tarih Seçici (Takvimli & Ok Tuşlu) */}
            <Text style={[styles.inputLabel, isDarkMode && { color: '#CBD5E1' }]}>Ders Tarihi:</Text>
            <InlineDatePicker
              value={lessonDate}
              onChange={setLessonDate}
              isDarkMode={isDarkMode}
            />

            {/* Ders Süresi */}
            <Text style={[styles.inputLabel, isDarkMode && { color: '#CBD5E1' }]}>Ders Süresi:</Text>
            <View style={styles.hoursRow}>
              {DURATION_OPTIONS.map((opt) => {
                const isSelected = lessonHours === opt.value;
                return (
                  <TouchableOpacity
                    key={opt.value}
                    style={[
                      styles.hourBtn,
                      isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                      isSelected && (isDarkMode ? { backgroundColor: '#312E81', borderColor: '#6366F1' } : styles.hourBtnActive),
                    ]}
                    onPress={() => setLessonHours(opt.value)}
                  >
                    <Text
                      style={[
                        styles.hourBtnText,
                        isDarkMode && { color: '#94A3B8' },
                        isSelected && (isDarkMode ? { color: '#C7D2FE' } : styles.hourBtnTextActive),
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Saatlik / Sabit Ders Ücreti */}
            <Text style={[styles.inputLabel, isDarkMode && { color: '#CBD5E1' }]}>
              {isFortyMinHours(parseFloat(lessonHours) || 0)
                ? 'Ders Ücreti - 40 dk Sabit (TL):'
                : 'Saatlik Ücret (TL):'}
            </Text>
            <TextInput
              style={[styles.input, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155', color: '#F8FAFC' }]}
              keyboardType="numeric"
              value={lessonRate}
              onChangeText={setLessonRate}
              placeholderTextColor="#64748B"
            />

            {/* Not */}
            <Text style={[styles.inputLabel, isDarkMode && { color: '#CBD5E1' }]}>Ders Notu (Opsiyonel):</Text>
            <TextInput
              style={[styles.input, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155', color: '#F8FAFC' }]}
              placeholder="Örn: Parabol konusu bitirildi"
              value={lessonNotes}
              onChangeText={setLessonNotes}
              placeholderTextColor="#64748B"
            />

            {/* Tutar Önizleme */}
            <View style={[styles.previewBox, isDarkMode && { backgroundColor: '#064E3B' }]}>
              <Text style={[styles.previewText, isDarkMode && { color: '#6EE7B7' }]}>
                Toplam: {getLessonTotal(parseFloat(lessonHours) || 0, parseFloat(lessonRate) || 0).toLocaleString('tr-TR')} TL
                {isFortyMinHours(parseFloat(lessonHours) || 0) ? ' (40 dk sabit)' : ''}
              </Text>
            </View>

            <TouchableOpacity
              style={[styles.saveBtn, submitting && { opacity: 0.6 }]}
              onPress={handleSaveLesson}
              disabled={submitting}
            >
              {submitting ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.saveBtnText}>
                  {editingLesson ? 'Güncellemeyi Kaydet' : 'Dersi Kaydet'}
                </Text>
              )}
            </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* MODAL: ÖĞRENCİ EKLE / DÜZENLE */}
      <Modal visible={studentModalVisible} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {editingStudent ? 'Öğrenciyi Düzenle 👤' : 'Yeni Öğrenci Ekle 👤'}
              </Text>
              <TouchableOpacity onPress={() => setStudentModalVisible(false)}>
                <Ionicons name="close" size={24} color="#64748B" />
              </TouchableOpacity>
            </View>

            <Text style={styles.inputLabel}>Öğrenci Adı Soyadı:</Text>
            <TextInput
              style={styles.input}
              placeholder="Örn: Tuana"
              value={studentName}
              onChangeText={setStudentName}
              placeholderTextColor="#94A3B8"
            />

            <Text style={styles.inputLabel}>Saatlik Ücret (TL):</Text>
            <TextInput
              style={styles.input}
              keyboardType="numeric"
              value={studentRate}
              onChangeText={setStudentRate}
              placeholderTextColor="#94A3B8"
            />

            <Text style={styles.inputLabel}>Ödeme Kaynağı:</Text>
            <View style={styles.hoursRow}>
              {['Elden', 'Kurs', 'Kozman'].map((src) => (
                <TouchableOpacity
                  key={src}
                  style={[styles.hourBtn, studentSource === src && styles.hourBtnActive]}
                  onPress={() => setStudentSource(src)}
                >
                  <Text style={[styles.hourBtnText, studentSource === src && styles.hourBtnTextActive]}>
                    {src}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Aktif / Pasif Anahtarı */}
            <View style={styles.switchRow}>
              <Text style={styles.inputLabel}>Öğrenci Durumu (Aktif mi?):</Text>
              <Switch
                value={studentIsActive}
                onValueChange={setStudentIsActive}
                trackColor={{ false: '#EF4444', true: '#10B981' }}
              />
            </View>

            <Text style={styles.inputLabel}>Renk Belirle:</Text>
            <View style={{ flexDirection: 'row', gap: 10, marginVertical: 8 }}>
              {colorPalette.map((c) => (
                <TouchableOpacity
                  key={c}
                  style={[
                    styles.colorCircle,
                    { backgroundColor: c },
                    studentColor === c && styles.colorCircleSelected,
                  ]}
                  onPress={() => setStudentColor(c)}
                />
              ))}
            </View>

            <TouchableOpacity
              style={[styles.saveBtn, { marginTop: 16 }, submitting && { opacity: 0.6 }]}
              onPress={handleSaveStudent}
              disabled={submitting}
            >
              {submitting ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.saveBtnText}>
                  {editingStudent ? 'Değişiklikleri Kaydet' : 'Öğrenciyi Kaydet'}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* MODAL: ÖĞRENCİ DERS & ÖDEME KARNESİ (GÜN GÜN DÖKÜM) */}
      <Modal visible={Boolean(detailStudent)} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={[styles.detailModalContent, isDarkMode && { backgroundColor: '#1E293B' }]}>
            {detailStudent && detailStudentData && (
              <>
                {/* Başlık */}
                <View style={styles.modalHeader}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                    <View style={[styles.avatar, { backgroundColor: detailStudent.color || '#3B82F6', width: 38, height: 38, borderRadius: 19 }]}>
                      <Text style={[styles.avatarText, { fontSize: 15 }]}>
                        {detailStudent.name.charAt(0).toUpperCase()}
                      </Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.modalTitle, isDarkMode && { color: '#F8FAFC' }]} numberOfLines={1}>
                        {detailStudent.name}
                      </Text>
                      <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B' }}>
                        {detailStudent.hourly_rate} {detailStudent.currency}/saat • {detailStudent.source}
                      </Text>
                    </View>
                  </View>
                  <TouchableOpacity onPress={() => setDetailStudent(null)} style={{ padding: 4 }}>
                    <Ionicons name="close" size={24} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                  </TouchableOpacity>
                </View>

                {/* Ay / Yıl Geçiş Çubuğu (◀ Aralık 2026 ▶ | Tümü) */}
                <View style={styles.detailMonthBar}>
                  <View style={styles.detailMonthStepper}>
                    <TouchableOpacity
                      style={[
                        styles.dayStepBtn,
                        isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                      ]}
                      onPress={() => changeDetailMonthBy(-1)}
                      activeOpacity={0.7}
                    >
                      <Ionicons name="chevron-back" size={16} color={isDarkMode ? '#E2E8F0' : '#334155'} />
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.detailMonthCenterBtn,
                        isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                        detailPeriodScope === 'month' && styles.periodPillActive,
                      ]}
                      onPress={() => setDetailPeriodScope('month')}
                      activeOpacity={0.75}
                    >
                      <Text
                        style={[
                          styles.periodPillText,
                          isDarkMode && { color: '#CBD5E1' },
                          detailPeriodScope === 'month' && styles.periodPillTextActive,
                        ]}
                      >
                        📅 {MONTH_NAMES[detailMonth - 1]} {detailYear}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.dayStepBtn,
                        isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                      ]}
                      onPress={() => changeDetailMonthBy(1)}
                      activeOpacity={0.7}
                    >
                      <Ionicons name="chevron-forward" size={16} color={isDarkMode ? '#E2E8F0' : '#334155'} />
                    </TouchableOpacity>
                  </View>

                  <TouchableOpacity
                    style={[
                      styles.detailAllTimeBtn,
                      isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                      detailPeriodScope === 'all' && styles.periodPillActive,
                    ]}
                    onPress={() => setDetailPeriodScope('all')}
                    activeOpacity={0.75}
                  >
                    <Text
                      style={[
                        styles.periodPillText,
                        isDarkMode && { color: '#CBD5E1' },
                        detailPeriodScope === 'all' && styles.periodPillTextActive,
                      ]}
                    >
                      Tümü
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* Öğrencinin Ders Yaptığı Aylar Hızlı Özet Çipleri (Kaydırmasız Çok Satırlı Grid) */}
                {detailStudentData.monthlySummaryPills.length > 0 && (
                  <View style={styles.detailMonthChipsWrap}>
                    {detailStudentData.monthlySummaryPills.map(mp => {
                      const isActive =
                        detailPeriodScope === 'month' &&
                        detailMonth === mp.month &&
                        detailYear === mp.year;
                      const shortYear = String(mp.year).slice(-2);
                      return (
                        <TouchableOpacity
                          key={mp.ym}
                          style={[
                            styles.detailMonthQuickChip,
                            isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                            isActive && styles.detailMonthQuickChipActive,
                          ]}
                          onPress={() => {
                            setDetailPeriodScope('month');
                            setDetailMonth(mp.month);
                            setDetailYear(mp.year);
                          }}
                          activeOpacity={0.75}
                        >
                          <Text
                            style={[
                              styles.detailMonthQuickChipText,
                              isDarkMode && { color: '#CBD5E1' },
                              isActive && styles.detailMonthQuickChipTextActive,
                            ]}
                          >
                            {MONTH_SHORT_NAMES[mp.month - 1]} '{shortYear} • {mp.count} ders
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                )}

                {/* Özet KPI Şeridi */}
                <View style={[styles.detailSummaryBox, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
                  <View style={styles.detailSummaryRow}>
                    <View style={styles.detailKpi}>
                      <Text style={[styles.detailKpiLabel, isDarkMode && { color: '#94A3B8' }]}>Ders</Text>
                      <Text style={[styles.detailKpiValue, isDarkMode && { color: '#F8FAFC' }]}>
                        {detailStudentData.totalLessons} Ders
                      </Text>
                    </View>
                    <View style={[styles.divider, isDarkMode && { backgroundColor: '#334155' }]} />
                    <View style={styles.detailKpi}>
                      <Text style={[styles.detailKpiLabel, isDarkMode && { color: '#94A3B8' }]}>Süre</Text>
                      <Text style={[styles.detailKpiValue, isDarkMode && { color: '#F8FAFC' }]}>
                        {formatMinutes(detailStudentData.totalMinutes, true)}
                      </Text>
                    </View>
                    <View style={[styles.divider, isDarkMode && { backgroundColor: '#334155' }]} />
                    <View style={styles.detailKpi}>
                      <Text style={[styles.detailKpiLabel, isDarkMode && { color: '#94A3B8' }]}>Hakediş</Text>
                      <Text style={[styles.detailKpiValue, { color: '#10B981' }]}>
                        {detailStudentData.totalIncome.toLocaleString('tr-TR')} TL
                      </Text>
                    </View>
                  </View>

                  <View style={[styles.detailBalanceStrip, isDarkMode && { borderTopColor: '#1E293B' }]}>
                    <Text style={[styles.detailBalanceItem, isDarkMode && { color: '#94A3B8' }]}>
                      Ödenen: <Text style={{ fontWeight: '700', color: '#10B981' }}>{detailStudentData.totalPaid.toLocaleString('tr-TR')} TL</Text>
                    </Text>
                    <Text style={[styles.detailBalanceItem, isDarkMode && { color: '#94A3B8' }]}>
                      {detailStudentData.balance > 0 ? (
                        <>Kalan: <Text style={{ fontWeight: '800', color: '#EF4444' }}>{detailStudentData.balance.toLocaleString('tr-TR')} TL</Text></>
                      ) : detailStudentData.balance < 0 ? (
                        <>Avans: <Text style={{ fontWeight: '800', color: '#3B82F6' }}>{Math.abs(detailStudentData.balance).toLocaleString('tr-TR')} TL</Text></>
                      ) : (
                        <Text style={{ fontWeight: '700', color: '#10B981' }}>Bakiye Kapandı</Text>
                      )}
                    </Text>
                  </View>
                </View>

                {/* Kaydırılabilir Gün Gün Ders & Ödeme Listesi */}
                <ScrollView style={{ flexGrow: 0, maxHeight: 340 }} showsVerticalScrollIndicator={false}>
                  <Text style={[styles.detailSectionTitle, isDarkMode && { color: '#E2E8F0' }]}>
                    📆 Gün Gün Dersler ({detailStudentData.groupedDays.length} gün • {detailStudentData.totalLessons} ders)
                  </Text>

                  {detailStudentData.groupedDays.length === 0 ? (
                    <Text style={[styles.detailEmptyText, isDarkMode && { color: '#64748B' }]}>
                      Bu dönemde kayıtlı ders yok.
                    </Text>
                  ) : (
                    detailStudentData.groupedDays.map(day => (
                      <View
                        key={day.dateStr}
                        style={[styles.detailDayCard, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}
                      >
                        <View style={styles.detailDayHeader}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={[styles.detailDayTitle, isDarkMode && { color: '#F8FAFC' }]}>
                              {formatTurkishDateWithDay(day.dateStr, detailPeriodScope === 'all')}
                            </Text>
                            {day.lessons.length > 1 && (
                              <View style={[styles.detailDayCountBadge, isDarkMode && { backgroundColor: '#312E81' }]}>
                                <Text style={[styles.detailDayCountText, isDarkMode && { color: '#C7D2FE' }]}>
                                  {day.lessons.length} ders
                                </Text>
                              </View>
                            )}
                          </View>
                          <Text style={[styles.detailDayTotal, isDarkMode && { color: '#34D399' }]}>
                            {formatMinutes(day.totalMinutes, false)} • {day.totalIncome.toLocaleString('tr-TR')} TL
                          </Text>
                        </View>

                        {day.lessons.map(l => {
                          const isForty = isFortyMinHours(l.hours);
                          const lTotal = getLessonTotal(l.hours, l.hourly_rate);
                          return (
                            <View key={l.id} style={styles.detailLessonRow}>
                              <View style={{ flex: 1 }}>
                                <Text style={[styles.detailLessonText, isDarkMode && { color: '#CBD5E1' }]}>
                                  • {isForty ? `40 dk (Sabit ${l.hourly_rate.toLocaleString('tr-TR')} TL)` : `${formatLessonDuration(l.hours)} (${l.hourly_rate.toLocaleString('tr-TR')} TL/saat)`} — {lTotal.toLocaleString('tr-TR')} TL
                                </Text>
                                {l.notes ? (
                                  <Text style={[styles.detailLessonNote, isDarkMode && { color: '#94A3B8' }]}>
                                    "{l.notes}"
                                  </Text>
                                ) : null}
                              </View>
                              <TouchableOpacity
                                style={{ padding: 4 }}
                                onPress={() => {
                                  setDetailStudent(null);
                                  openEditLessonModal(l);
                                }}
                              >
                                <Ionicons name="pencil" size={14} color={isDarkMode ? '#818CF8' : '#4F46E5'} />
                              </TouchableOpacity>
                            </View>
                          );
                        })}
                      </View>
                    ))
                  )}

                  {/* Alınan Ödemeler Bölümü */}
                  <Text style={[styles.detailSectionTitle, { marginTop: 14 }, isDarkMode && { color: '#E2E8F0' }]}>
                    💰 Alınan Ödemeler ({detailStudentData.payments.length})
                  </Text>

                  {detailStudentData.payments.length === 0 ? (
                    <Text style={[styles.detailEmptyText, isDarkMode && { color: '#64748B' }]}>
                      Bu dönemde kayıtlı ödeme yok.
                    </Text>
                  ) : (
                    detailStudentData.payments.map(p => (
                      <View
                        key={p.id}
                        style={[styles.detailDayCard, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}
                      >
                        <View style={styles.detailDayHeader}>
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.detailDayTitle, isDarkMode && { color: '#F8FAFC' }]}>
                              {formatTurkishDateWithDay(p.payment_date, detailPeriodScope === 'all')} • {p.payment_method}
                            </Text>
                            {p.payer_name ? (
                              <Text style={[styles.detailLessonNote, isDarkMode && { color: '#94A3B8' }]}>
                                Kimden: {p.payer_name}
                              </Text>
                            ) : null}
                            {p.notes ? (
                              <Text style={[styles.detailLessonNote, isDarkMode && { color: '#CBD5E1' }]}>
                                "{p.notes}"
                              </Text>
                            ) : null}
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text style={[styles.detailDayTotal, isDarkMode && { color: '#34D399' }]}>
                              +{Number(p.amount).toLocaleString('tr-TR')} TL
                            </Text>
                            <TouchableOpacity
                              onPress={() => {
                                setDetailStudent(null);
                                openEditPaymentModal(p);
                              }}
                            >
                              <Ionicons name="pencil" size={14} color={isDarkMode ? '#818CF8' : '#4F46E5'} />
                            </TouchableOpacity>
                          </View>
                        </View>
                      </View>
                    ))
                  )}
                </ScrollView>

                {/* Alt Aksiyon Butonları */}
                <View style={styles.detailFooterActions}>
                  <TouchableOpacity
                    style={[styles.detailCopyBtn, isDarkMode && { backgroundColor: '#312E81', borderColor: '#6366F1' }]}
                    onPress={handleCopyStudentDetail}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="copy-outline" size={16} color={isDarkMode ? '#C7D2FE' : '#4F46E5'} />
                    <Text style={[styles.detailCopyBtnText, isDarkMode && { color: '#C7D2FE' }]}>
                      Dökümü Kopyala
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.detailPayBtn}
                    onPress={() => {
                      const stu = detailStudent;
                      const suggested = detailStudentData.allTimeBalance > 0 ? detailStudentData.allTimeBalance : undefined;
                      setDetailStudent(null);
                      openNewPaymentModal(stu, suggested);
                    }}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="wallet-outline" size={16} color="#FFFFFF" />
                    <Text style={styles.detailPayBtnText}>Ödeme Ekle</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
          </View>
        </View>
      </Modal>

      {/* MODAL: ÖDEME EKLE / DÜZENLE */}
      <Modal visible={paymentModalVisible} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, isDarkMode && { backgroundColor: '#1E293B' }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, isDarkMode && { color: '#F8FAFC' }]}>
                {editingPayment ? 'Ödemeyi Düzenle ✏️' : 'Yeni Ödeme Kaydet 💰'}
              </Text>
              <TouchableOpacity onPress={() => setPaymentModalVisible(false)}>
                <Ionicons name="close" size={24} color={isDarkMode ? '#94A3B8' : '#64748B'} />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              {/* Öğrenci Seçimi (Opsiyonel) */}
              <Text style={[styles.inputLabel, isDarkMode && { color: '#CBD5E1' }]}>
                Öğrenci (Opsiyonel — serbest kayıt için boş bırakabilirsin):
              </Text>
              <TouchableOpacity
                style={[styles.dropdownSelector, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}
                onPress={() => setIsPaymentDropdownOpen(!isPaymentDropdownOpen)}
              >
                {paymentStudent ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={[styles.chipDot, { backgroundColor: paymentStudent.color || '#3B82F6', width: 12, height: 12 }]} />
                    <Text style={[styles.dropdownSelectedText, isDarkMode && { color: '#F8FAFC' }]}>
                      {paymentStudent.name} ({paymentStudent.source})
                    </Text>
                  </View>
                ) : (
                  <Text style={{ color: '#94A3B8', fontSize: 14 }}>Öğrenci seçmeden serbest ödeme...</Text>
                )}
                <Ionicons
                  name={isPaymentDropdownOpen ? 'chevron-up' : 'chevron-down'}
                  size={18}
                  color={isDarkMode ? '#94A3B8' : '#64748B'}
                />
              </TouchableOpacity>

              {isPaymentDropdownOpen && (
                <View style={[styles.dropdownListContainer, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
                  <View style={[styles.dropdownSearchWrapper, isDarkMode && { backgroundColor: '#1E293B' }]}>
                    <Ionicons name="search" size={16} color="#94A3B8" />
                    <TextInput
                      style={[styles.dropdownSearchInput, isDarkMode && { color: '#F8FAFC' }]}
                      placeholder="Öğrenci ara..."
                      value={paymentStudentSearch}
                      onChangeText={setPaymentStudentSearch}
                      placeholderTextColor="#64748B"
                    />
                    {paymentStudentSearch.length > 0 && (
                      <TouchableOpacity onPress={() => setPaymentStudentSearch('')}>
                        <Ionicons name="close-circle" size={16} color="#94A3B8" />
                      </TouchableOpacity>
                    )}
                  </View>

                  <ScrollView style={{ maxHeight: 170 }} nestedScrollEnabled>
                    {/* Serbest / Öğrencisiz Seçenek */}
                    <TouchableOpacity
                      style={[
                        styles.dropdownItem,
                        isDarkMode && { borderBottomColor: '#1E293B' },
                        !paymentStudent && (isDarkMode ? { backgroundColor: '#312E81' } : styles.dropdownItemActive),
                      ]}
                      onPress={() => {
                        setPaymentStudent(null);
                        setIsPaymentDropdownOpen(false);
                        setPaymentStudentSearch('');
                      }}
                    >
                      <Text style={[styles.dropdownItemText, isDarkMode && { color: '#CBD5E1' }, !paymentStudent && { fontWeight: '700', color: isDarkMode ? '#818CF8' : '#4F46E5' }]}>
                        — Öğrenci Seçme (Serbest İsim / Not) —
                      </Text>
                    </TouchableOpacity>

                    {students
                      .filter(s => s.name.toLowerCase().includes(paymentStudentSearch.toLowerCase()))
                      .map(s => (
                        <TouchableOpacity
                          key={s.id}
                          style={[
                            styles.dropdownItem,
                            isDarkMode && { borderBottomColor: '#1E293B' },
                            paymentStudent?.id === s.id && (isDarkMode ? { backgroundColor: '#312E81' } : styles.dropdownItemActive),
                          ]}
                          onPress={() => {
                            setPaymentStudent(s);
                            setIsPaymentDropdownOpen(false);
                            setPaymentStudentSearch('');
                          }}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <View style={[styles.chipDot, { backgroundColor: s.color || '#3B82F6' }]} />
                            <Text style={[styles.dropdownItemText, isDarkMode && { color: '#E2E8F0' }, paymentStudent?.id === s.id && { fontWeight: '700', color: isDarkMode ? '#818CF8' : '#4F46E5' }]}>
                              {s.name}
                            </Text>
                          </View>
                          <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B' }}>
                            {s.source}{!s.is_active ? ' • Pasif' : ''}
                          </Text>
                        </TouchableOpacity>
                      ))}
                  </ScrollView>
                </View>
              )}

              {/* Kimden / Serbest Başlık */}
              <Text style={[styles.inputLabel, isDarkMode && { color: '#CBD5E1' }]}>
                Kimden / Başlık {paymentStudent ? '(Opsiyonel — ör. Annesi / Kurum)' : '(Örn: Ahmet Veli / Kozman)'}:
              </Text>
              <TextInput
                style={[styles.input, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155', color: '#F8FAFC' }]}
                placeholder={paymentStudent ? 'Örn: Annesi IBAN attı' : 'Örn: Kozman Kasım Ödemesi'}
                value={paymentPayerName}
                onChangeText={setPaymentPayerName}
                placeholderTextColor="#64748B"
              />

              {/* Tutar (TL) */}
              <Text style={[styles.inputLabel, isDarkMode && { color: '#CBD5E1' }]}>Alınan Tutar (TL):</Text>
              <TextInput
                style={[styles.input, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155', color: '#F8FAFC' }]}
                keyboardType="numeric"
                placeholder="Örn: 3000"
                value={paymentAmount}
                onChangeText={setPaymentAmount}
                placeholderTextColor="#64748B"
              />

              {/* Tarih Seçici (Takvimli & Ok Tuşlu) */}
              <Text style={[styles.inputLabel, isDarkMode && { color: '#CBD5E1' }]}>Ödeme Tarihi:</Text>
              <InlineDatePicker
                value={paymentDate}
                onChange={setPaymentDate}
                isDarkMode={isDarkMode}
              />

              {/* Ödeme Yöntemi */}
              <Text style={[styles.inputLabel, isDarkMode && { color: '#CBD5E1' }]}>Ödeme Yöntemi:</Text>
              <View style={styles.hoursRow}>
                {PAYMENT_METHODS.map(method => {
                  const isSelected = paymentMethod === method;
                  return (
                    <TouchableOpacity
                      key={method}
                      style={[
                        styles.hourBtn,
                        isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                        isSelected && (isDarkMode ? { backgroundColor: '#312E81', borderColor: '#6366F1' } : styles.hourBtnActive),
                      ]}
                      onPress={() => setPaymentMethod(method)}
                    >
                      <Text
                        style={[
                          styles.hourBtnText,
                          isDarkMode && { color: '#94A3B8' },
                          isSelected && (isDarkMode ? { color: '#C7D2FE' } : styles.hourBtnTextActive),
                        ]}
                      >
                        {method}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* Not / Serbest Yazı */}
              <Text style={[styles.inputLabel, isDarkMode && { color: '#CBD5E1' }]}>Not / Açıklama (Opsiyonel):</Text>
              <TextInput
                style={[
                  styles.input,
                  { minHeight: 68, textAlignVertical: 'top' },
                  isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155', color: '#F8FAFC' },
                ]}
                placeholder="Örn: Kasım 3 dersin parası, 500 TL Aralık'a avans kaldı"
                value={paymentNotes}
                onChangeText={setPaymentNotes}
                placeholderTextColor="#64748B"
                multiline
              />

              {paymentError && (
                <View style={[styles.inlineErrorBox, isDarkMode && { backgroundColor: '#450A0A', borderColor: '#B91C1C' }]}>
                  <Ionicons name="alert-circle-outline" size={18} color={isDarkMode ? '#FCA5A5' : '#DC2626'} />
                  <Text style={[styles.inlineErrorText, isDarkMode && { color: '#FECACA' }]}>
                    {paymentError}
                  </Text>
                </View>
              )}

              <TouchableOpacity
                style={[styles.saveBtn, { backgroundColor: '#059669' }, submitting && { opacity: 0.6 }]}
                onPress={handleSavePayment}
                disabled={submitting}
              >
                {submitting ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.saveBtnText}>
                    {editingPayment ? 'Ödemeyi Güncelle' : 'Ödemeyi Kaydet'}
                  </Text>
                )}
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* MODAL: AY VE YIL SEÇİCİ (MODERN SELECT POPUP) */}
      <Modal visible={isMonthPickerOpen} animationType="fade" transparent>
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setIsMonthPickerOpen(false)}
        >
          <View
            style={[styles.monthPickerCard, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.monthPickerHeader}>
              <Text style={[styles.monthPickerTitle, isDarkMode && { color: '#F8FAFC' }]}>
                Dönem Seçin
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                {(selectedMonth !== currentRealDate.getMonth() + 1 ||
                  selectedYear !== currentRealDate.getFullYear()) && (
                  <TouchableOpacity
                    style={[styles.todayShortcutBtn, isDarkMode && { backgroundColor: '#312E81' }]}
                    onPress={() => {
                      setSelectedMonth(currentRealDate.getMonth() + 1);
                      setSelectedYear(currentRealDate.getFullYear());
                      setSelectedDateFilter(null);
                      setIsCalendarOpen(false);
                      setIsMonthPickerOpen(false);
                    }}
                  >
                    <Text style={[styles.todayShortcutText, isDarkMode && { color: '#C7D2FE' }]}>
                      Bu Ay
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity onPress={() => setIsMonthPickerOpen(false)}>
                  <Ionicons name="close" size={22} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                </TouchableOpacity>
              </View>
            </View>

            {/* Yıl Değiştirici (◀ 2026 ▶ -> 2027, 2028...) */}
            <View style={[styles.yearPickerRow, isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' }]}>
              <TouchableOpacity
                style={[styles.yearStepBtn, isDarkMode && { backgroundColor: '#1E293B' }]}
                onPress={() => setPickerYear(prev => prev - 1)}
                activeOpacity={0.7}
              >
                <Ionicons name="chevron-back" size={18} color={isDarkMode ? '#E2E8F0' : '#334155'} />
              </TouchableOpacity>

              <Text style={[styles.yearPickerTitle, isDarkMode && { color: '#F8FAFC' }]}>
                {pickerYear}
              </Text>

              <TouchableOpacity
                style={[styles.yearStepBtn, isDarkMode && { backgroundColor: '#1E293B' }]}
                onPress={() => setPickerYear(prev => prev + 1)}
                activeOpacity={0.7}
              >
                <Ionicons name="chevron-forward" size={18} color={isDarkMode ? '#E2E8F0' : '#334155'} />
              </TouchableOpacity>
            </View>

            <View style={styles.monthGrid}>
              {MONTH_NAMES.map((mName, idx) => {
                const mNum = idx + 1;
                const isSelected = selectedMonth === mNum && selectedYear === pickerYear;
                const countInMonth = lessonCountsForPickerYear[mNum] || 0;
                return (
                  <TouchableOpacity
                    key={mName}
                    style={[
                      styles.monthGridItem,
                      isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                      isSelected && (isDarkMode ? { backgroundColor: '#4F46E5', borderColor: '#4F46E5' } : styles.monthGridItemActive),
                    ]}
                    onPress={() => {
                      setSelectedMonth(mNum);
                      setSelectedYear(pickerYear);
                      setSelectedDateFilter(null);
                      setIsCalendarOpen(false);
                      setIsMonthPickerOpen(false);
                    }}
                  >
                    <Text
                      style={[
                        styles.monthGridText,
                        isDarkMode && { color: '#CBD5E1' },
                        isSelected && { color: '#FFFFFF', fontWeight: '800' },
                      ]}
                    >
                      {mName}
                    </Text>
                    {countInMonth > 0 && (
                      <Text
                        style={[
                          styles.monthGridCount,
                          isDarkMode && { color: '#818CF8' },
                          isSelected && { color: '#E0E7FF' },
                        ]}
                      >
                        {countInMonth} ders
                      </Text>
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        </TouchableOpacity>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    height: '100%',
    backgroundColor: '#F8FAFC',
    overflow: 'hidden',
  },
  header: {
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  headerSubtitle: {
    fontSize: 11,
    fontWeight: '700',
    color: '#6366F1',
    letterSpacing: 0.5,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#0F172A',
    marginTop: 2,
  },
  headerMonthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
  },
  headerMonthStepBtn: {
    width: 26,
    height: 26,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerMonthSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 2,
    paddingHorizontal: 4,
    borderRadius: 8,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#4F46E5',
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 20,
    gap: 4,
    elevation: 3,
  },
  addBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 14,
  },
  logoutBtn: {
    padding: 8,
    borderRadius: 12,
    backgroundColor: '#EEF2FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  themeToggleBtn: {
    padding: 8,
    borderRadius: 12,
    backgroundColor: '#EEF2FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  themeToggleBtnDark: {
    backgroundColor: '#334155',
  },
  dropdownSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginVertical: 4,
  },
  dropdownSelectedText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  dropdownListContainer: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    marginTop: 4,
    marginBottom: 8,
    padding: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 3,
  },
  dropdownSearchWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginBottom: 6,
  },
  dropdownSearchInput: {
    flex: 1,
    marginLeft: 6,
    fontSize: 13,
    color: '#0F172A',
    paddingVertical: 2,
  },
  dropdownItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F8FAFC',
  },
  dropdownItemActive: {
    backgroundColor: '#EEF2FF',
  },
  dropdownItemText: {
    fontSize: 14,
    color: '#334155',
  },
  accountSettingsCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginTop: 24,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  accountSettingsTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  accountSettingsSub: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 4,
    marginBottom: 14,
  },
  simpleLogoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingVertical: 12,
    gap: 8,
  },
  simpleLogoutBtnText: {
    color: '#EF4444',
    fontSize: 14,
    fontWeight: '700',
  },
  monthSelectorBar: {
    backgroundColor: '#FFFFFF',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  monthScroll: {
    paddingHorizontal: 12,
    gap: 6,
  },
  monthChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
  },
  monthChipActive: {
    backgroundColor: '#4F46E5',
  },
  monthChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748B',
  },
  monthChipTextActive: {
    color: '#FFFFFF',
  },
  summaryCard: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  summaryItem: {
    flex: 1,
    alignItems: 'center',
  },
  divider: {
    width: 1,
    height: 32,
    backgroundColor: '#E2E8F0',
  },
  summaryLabel: {
    fontSize: 11,
    color: '#64748B',
    marginBottom: 3,
  },
  summaryValue: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
  },
  dateFilterContainer: {
    marginBottom: 12,
  },
  calendarControlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
  },
  allMonthChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
  },
  allMonthChipActive: {
    backgroundColor: '#4F46E5',
    borderColor: '#4F46E5',
  },
  allMonthChipText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  allMonthChipTextActive: {
    color: '#FFFFFF',
  },
  calendarRightControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dayStepBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayStepBtnDisabled: {
    opacity: 0.45,
  },
  calendarToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 12,
  },
  calendarToggleBtnActive: {
    backgroundColor: '#EEF2FF',
    borderColor: '#4F46E5',
  },
  calendarToggleText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#475569',
  },
  calendarToggleTextActive: {
    color: '#4F46E5',
    fontWeight: '700',
  },
  calendarCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 10,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  calendarWeekRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
  },
  calendarWeekdayText: {
    flex: 1,
    textAlign: 'center',
    fontSize: 11,
    fontWeight: '700',
    color: '#64748B',
    paddingVertical: 4,
  },
  calendarCellEmpty: {
    flex: 1,
    height: 44,
    marginHorizontal: 2,
  },
  calendarDayCell: {
    flex: 1,
    height: 44,
    marginHorizontal: 2,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
  },
  calendarDayCellHasLesson: {
    backgroundColor: '#F8FAFC',
    borderColor: '#E2E8F0',
  },
  calendarDayCellHasLessonDark: {
    backgroundColor: '#0F172A',
    borderColor: '#334155',
  },
  calendarDayCellToday: {
    borderColor: '#6366F1',
    borderWidth: 1.5,
  },
  calendarDayCellTodayDark: {
    borderColor: '#818CF8',
    borderWidth: 1.5,
  },
  calendarDayCellSelected: {
    backgroundColor: '#4F46E5',
    borderColor: '#4F46E5',
  },
  calendarDayNum: {
    fontSize: 13,
    fontWeight: '600',
    color: '#94A3B8',
  },
  calendarDayNumSelected: {
    color: '#FFFFFF',
    fontWeight: '800',
  },
  calendarCountPill: {
    marginTop: 2,
    backgroundColor: '#EEF2FF',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 6,
    minWidth: 18,
    alignItems: 'center',
  },
  calendarCountPillSelected: {
    backgroundColor: 'rgba(255,255,255,0.22)',
  },
  calendarCountText: {
    fontSize: 9,
    fontWeight: '800',
    color: '#4F46E5',
  },
  calendarCountTextSelected: {
    color: '#FFFFFF',
  },
  calendarCountPlaceholder: {
    height: 14,
  },
  calendarFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
    paddingTop: 8,
    paddingHorizontal: 4,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  calendarLegendText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  calendarActionLink: {
    fontSize: 12,
    fontWeight: '700',
    color: '#4F46E5',
  },
  calendarCloseLink: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
  },
  dateFilterHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  daySummaryInline: {
    fontSize: 12,
    fontWeight: '700',
    color: '#059669',
  },
  emptyQuickAddBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 12,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: '#EEF2FF',
    borderWidth: 1,
    borderColor: '#C7D2FE',
  },
  emptyQuickAddText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#4F46E5',
  },
  clearFilterText: {
    fontSize: 12,
    color: '#4F46E5',
    fontWeight: '600',
  },
  sectionHeaderTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#334155',
  },
  dayBadge: {
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    marginRight: 6,
    minWidth: 54,
  },
  dayBadgeActive: {
    backgroundColor: '#4F46E5',
    borderColor: '#4F46E5',
  },
  dayBadgeNum: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
  },
  dayBadgeNumActive: {
    color: '#FFFFFF',
  },
  dayBadgeCount: {
    fontSize: 10,
    color: '#64748B',
    marginTop: 2,
  },
  dayBadgeCountActive: {
    color: '#E0E7FF',
  },
  lessonCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#F1F5F9',
  },
  colorBadge: {
    width: 5,
    height: 48,
    borderRadius: 4,
  },
  studentName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#1E293B',
  },
  lessonDate: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  lessonNotes: {
    fontSize: 12,
    color: '#94A3B8',
    marginTop: 3,
    fontStyle: 'italic',
  },
  lessonPrice: {
    fontSize: 15,
    fontWeight: '800',
    color: '#059669',
  },
  sourceTag: {
    fontSize: 10,
    color: '#64748B',
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    marginTop: 4,
  },
  actionButtonsCol: {
    flexDirection: 'column',
    gap: 8,
    paddingLeft: 4,
  },
  actionIconBtn: {
    padding: 4,
  },
  studentFilterRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingTop: 12,
    gap: 8,
  },
  studentFilterBtn: {
    flex: 1,
    paddingVertical: 8,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  studentFilterBtnActive: {
    backgroundColor: '#EEF2FF',
    borderColor: '#4F46E5',
  },
  studentFilterBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748B',
  },
  studentFilterBtnTextActive: {
    color: '#4F46E5',
    fontWeight: '700',
  },
  newStudentBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EEF2FF',
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
    gap: 8,
    borderWidth: 1,
    borderColor: '#C7D2FE',
    borderStyle: 'dashed',
  },
  newStudentBtnText: {
    color: '#4F46E5',
    fontWeight: '700',
    fontSize: 14,
  },
  studentCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#F1F5F9',
  },
  passiveCard: {
    opacity: 0.65,
    backgroundColor: '#F8FAFC',
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 17,
  },
  studentCardName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  studentCardDetail: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  editStudentBtn: {
    padding: 6,
  },
  quickAddLessonBtn: {
    padding: 4,
  },
  statsHeaderBox: {
    backgroundColor: '#4F46E5',
    borderRadius: 16,
    padding: 18,
    marginBottom: 14,
  },
  statsMonthTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  statsMonthSub: {
    fontSize: 12,
    color: '#C7D2FE',
    marginTop: 4,
  },
  statsRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 10,
  },
  statBoxMini: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderLeftWidth: 4,
  },
  statBoxLabelMini: {
    fontSize: 12,
    color: '#64748B',
  },
  statBoxValueMini: {
    fontSize: 18,
    fontWeight: '800',
    marginTop: 4,
  },
  statsToggleRow: {
    flexDirection: 'row',
    backgroundColor: '#EEF2FF',
    borderRadius: 12,
    padding: 4,
    marginVertical: 12,
    gap: 4,
  },
  statsToggleBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 10,
    gap: 6,
  },
  statsToggleBtnActive: {
    backgroundColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
    elevation: 2,
  },
  statsToggleBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748B',
  },
  statsToggleBtnTextActive: {
    color: '#4F46E5',
    fontWeight: '700',
  },
  breakdownCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#F1F5F9',
  },
  breakdownDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  breakdownName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  breakdownIncome: {
    fontSize: 15,
    fontWeight: '800',
    color: '#059669',
  },
  breakdownSub: {
    fontSize: 12,
    color: '#64748B',
  },
  breakdownPercent: {
    fontSize: 12,
    fontWeight: '700',
    color: '#6366F1',
  },
  progressBarBg: {
    height: 6,
    backgroundColor: '#F1F5F9',
    borderRadius: 3,
    marginTop: 8,
    overflow: 'hidden',
  },
  progressBarFill: {
    height: '100%',
    borderRadius: 3,
  },
  copySummaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EEF2FF',
    borderRadius: 8,
    paddingVertical: 9,
    paddingHorizontal: 12,
    marginTop: 10,
    gap: 6,
    borderWidth: 1,
    borderColor: '#E0E7FF',
  },
  copySummaryBtnText: {
    color: '#4F46E5',
    fontSize: 12,
    fontWeight: '700',
  },
  tabBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 70,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingBottom: 10,
  },
  tabItem: {
    alignItems: 'center',
    gap: 4,
  },
  tabText: {
    fontSize: 11,
    color: '#94A3B8',
    fontWeight: '500',
  },
  tabTextActive: {
    color: '#4F46E5',
    fontWeight: '700',
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 40,
  },
  emptyContainer: {
    alignItems: 'center',
    paddingVertical: 20,
  },
  emptyText: {
    color: '#94A3B8',
    fontSize: 14,
  },
  loadingText: {
    marginTop: 10,
    color: '#64748B',
    fontSize: 14,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 22,
    maxHeight: '90%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0F172A',
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
    marginTop: 10,
    marginBottom: 4,
  },
  studentChips: {
    flexDirection: 'row',
    marginVertical: 4,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 18,
    marginRight: 6,
    gap: 6,
  },
  chipDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  chipText: {
    fontSize: 13,
    color: '#334155',
    fontWeight: '600',
  },
  hoursRow: {
    flexDirection: 'row',
    gap: 5,
    marginVertical: 4,
  },
  hourBtn: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingVertical: 8,
    paddingHorizontal: 2,
    alignItems: 'center',
    borderRadius: 8,
  },
  hourBtnActive: {
    backgroundColor: '#EEF2FF',
    borderColor: '#4F46E5',
  },
  hourBtnText: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '600',
  },
  hourBtnTextActive: {
    color: '#4F46E5',
    fontWeight: '800',
  },
  input: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: '#0F172A',
  },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
  },
  previewBox: {
    backgroundColor: '#F0FDF4',
    padding: 10,
    borderRadius: 10,
    marginTop: 12,
    alignItems: 'center',
  },
  previewText: {
    fontSize: 15,
    fontWeight: '800',
    color: '#166534',
  },
  saveBtn: {
    backgroundColor: '#4F46E5',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 14,
  },
  saveBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 15,
  },
  colorCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
  },
  colorCircleSelected: {
    borderWidth: 3,
    borderColor: '#0F172A',
  },
  monthPickerCard: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    paddingBottom: 36,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
    elevation: 8,
  },
  monthPickerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  monthPickerTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0F172A',
  },
  monthGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    justifyContent: 'space-between',
  },
  monthGridItem: {
    width: '31%',
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthGridItemActive: {
    backgroundColor: '#4F46E5',
    borderColor: '#4F46E5',
  },
  monthGridText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#334155',
  },
  // Ödemeler & Bakiye Stilleri
  tableMissingBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  tableMissingTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#92400E',
  },
  tableMissingDesc: {
    fontSize: 12,
    color: '#B45309',
    marginTop: 2,
  },
  newPaymentBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ECFDF5',
    borderRadius: 12,
    padding: 12,
    marginBottom: 6,
    gap: 8,
    borderWidth: 1,
    borderColor: '#6EE7B7',
    borderStyle: 'dashed',
  },
  newPaymentBtnText: {
    color: '#059669',
    fontWeight: '700',
    fontSize: 14,
  },
  periodPillRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 10,
  },
  periodPill: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
  },
  periodPillActive: {
    backgroundColor: '#4F46E5',
    borderColor: '#4F46E5',
  },
  periodPillText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  periodPillTextActive: {
    color: '#FFFFFF',
  },
  paymentSearchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 12,
    gap: 8,
  },
  paymentSearchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0F172A',
    paddingVertical: 2,
  },
  balanceHintText: {
    fontSize: 12,
    color: '#64748B',
    marginBottom: 10,
    paddingHorizontal: 2,
  },
  balanceCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 13,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  balancePill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
  },
  balancePillText: {
    fontSize: 12,
    fontWeight: '800',
  },
  balanceFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    gap: 8,
  },
  balanceMetaText: {
    fontSize: 12,
    color: '#64748B',
    flex: 1,
  },
  quickPayBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#ECFDF5',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  quickPayBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#059669',
  },
  // Öğrenci Karne Modalı Stilleri
  detailModalContent: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    maxHeight: '90%',
  },
  detailSummaryBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 12,
  },
  detailSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  detailKpi: {
    flex: 1,
    alignItems: 'center',
  },
  detailKpiLabel: {
    fontSize: 11,
    color: '#64748B',
    marginBottom: 2,
  },
  detailKpiValue: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  detailBalanceStrip: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  detailBalanceItem: {
    fontSize: 12,
    color: '#475569',
  },
  detailSectionTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#334155',
    marginBottom: 8,
  },
  detailEmptyText: {
    fontSize: 13,
    color: '#94A3B8',
    textAlign: 'center',
    paddingVertical: 14,
  },
  detailDayCard: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 11,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  detailDayHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  detailDayTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  detailDayCountBadge: {
    backgroundColor: '#EEF2FF',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  detailDayCountText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#4F46E5',
  },
  detailDayTotal: {
    fontSize: 12,
    fontWeight: '800',
    color: '#059669',
  },
  detailLessonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
    gap: 6,
  },
  detailLessonText: {
    fontSize: 12,
    color: '#475569',
  },
  detailLessonNote: {
    fontSize: 11,
    color: '#64748B',
    fontStyle: 'italic',
    marginTop: 2,
  },
  detailFooterActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  detailCopyBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#EEF2FF',
    borderWidth: 1,
    borderColor: '#C7D2FE',
    paddingVertical: 12,
    borderRadius: 12,
  },
  detailCopyBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#4F46E5',
  },
  detailPayBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#059669',
    paddingVertical: 12,
    borderRadius: 12,
  },
  detailPayBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  detailMonthBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  detailMonthStepper: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  detailMonthCenterBtn: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
  },
  detailAllTimeBtn: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
  },
  detailMonthQuickChip: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
  },
  detailMonthQuickChipActive: {
    backgroundColor: '#EEF2FF',
    borderColor: '#4F46E5',
  },
  detailMonthQuickChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  detailMonthQuickChipTextActive: {
    color: '#4F46E5',
  },
  inlineErrorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 10,
    padding: 10,
    marginTop: 12,
  },
  inlineErrorText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: '#B91C1C',
  },
  yearPickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 6,
    marginBottom: 14,
  },
  yearStepBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  yearPickerTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0F172A',
  },
  todayShortcutBtn: {
    backgroundColor: '#EEF2FF',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  todayShortcutText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#4F46E5',
  },
  monthGridCount: {
    fontSize: 10,
    fontWeight: '700',
    color: '#4F46E5',
    marginTop: 3,
  },
  detailMonthChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 10,
  },
  // InlineDatePicker Stilleri
  inlineDateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginVertical: 2,
  },
  inlineDateStepBtn: {
    width: 36,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineDateDisplayBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 38,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  inlineDateDisplayText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  inlineDateTodayBtn: {
    height: 38,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: '#EEF2FF',
    borderWidth: 1,
    borderColor: '#C7D2FE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineDateTodayText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#4F46E5',
  },
  inlineCalendarCard: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    padding: 10,
    marginTop: 6,
    marginBottom: 4,
  },
  inlineCalendarHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  inlineCalendarNavBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineCalendarMonthTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0F172A',
  },
  inlineCalCellEmpty: {
    flex: 1,
    height: 32,
    marginHorizontal: 1,
  },
  inlineCalCell: {
    flex: 1,
    height: 32,
    marginHorizontal: 1,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineCalCellText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  inlineDateManualInput: {
    marginTop: 6,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 12,
    color: '#0F172A',
    textAlign: 'center',
  },
});
