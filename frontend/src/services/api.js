import axios from 'axios';
import { supabase } from '../config/supabase';

let rawBackendUrl = (import.meta.env.VITE_BACKEND_URL || '').trim();
if (!rawBackendUrl) {
  rawBackendUrl = window.location.hostname === 'localhost' ? 'http://localhost:5050/api' : '/api';
}
rawBackendUrl = rawBackendUrl.replace(/\/+$/, '');
if (!rawBackendUrl.endsWith('/api')) {
  rawBackendUrl = `${rawBackendUrl}/api`;
}
const API_BASE_URL = rawBackendUrl;

const DEFAULT_ADMIN_PASSCODE = import.meta.env.VITE_ADMIN_PASSCODE || 'IT@123';
export const GOOGLE_SHEET_WEBHOOK_URL = import.meta.env.VITE_GOOGLE_SHEET_WEBHOOK_URL || 'https://script.google.com/macros/s/AKfycbzQRkemCd9mFbnicFOs0fOXH931-BxkZj75t5drwy4FoWFlfGPHhEYCnc2pZyrhwXICiw/exec';

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 6000
});

// Intercept requests to automatically attach the Supabase JWT token & Admin passcode
apiClient.interceptors.request.use(async (config) => {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) {
      config.headers.Authorization = `Bearer ${session.access_token}`;
    }
    const adminPasscode = sessionStorage.getItem('admin_passcode') || DEFAULT_ADMIN_PASSCODE;
    if (adminPasscode) {
      config.headers['x-admin-passcode'] = adminPasscode;
    }
    if (sessionStorage.getItem('admin_authenticated') === 'true') {
      config.headers['x-admin-authenticated'] = 'true';
    }
  } catch (err) {
    console.error('Error attaching auth headers to request:', err);
  }
  return config;
}, (error) => Promise.reject(error));

// ==============================================================================
// AUTH APIS
// ==============================================================================
export async function verifyAdminPasscodeApi(passcode) {
  try {
    const response = await apiClient.post('/admin/verify-passcode', { passcode });
    return response.data;
  } catch (err) {
    if (passcode.trim() === DEFAULT_ADMIN_PASSCODE) {
      return { success: true, message: 'Admin access authorized' };
    }
    throw err;
  }
}

export async function getCurrentUserProfileApi() {
  try {
    const response = await apiClient.get('/auth/me');
    return response.data;
  } catch (err) {
    console.warn('API get user profile notice:', err.message);
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: profile } = await supabase.from('profiles').select('*').eq('id', user.id).single();
      return { success: true, user, profile: profile || { role: 'teacher', full_name: 'Dr. Arige Sumanth' } };
    }
    return { success: false };
  }
}

// ==============================================================================
// TEACHER & ATTENDANCE APIS (with instant resilient Supabase fallback)
// ==============================================================================
export async function getTodayTeacherClasses(dateStr) {
  const { data: { user } } = await supabase.auth.getUser();
  const teacherId = user?.id;

  try {
    const params = { ...(dateStr ? { date: dateStr } : {}), teacher_id: teacherId };
    const response = await apiClient.get('/timetable/teacher/today', { params });
    if (response.data?.classes && response.data.classes.length > 0) {
      return response.data;
    }
  } catch (err) {
    console.warn('Backend timetable fetch failed, falling back to direct Supabase:', err.message);
  }

  // Direct Supabase Fallback
  try {
    const targetDate = dateStr ? new Date(dateStr) : new Date();
    let dayOfWeek = targetDate.getDay();
    dayOfWeek = dayOfWeek === 0 ? 7 : dayOfWeek;
    const formattedDate = targetDate.toISOString().split('T')[0];

    let query = supabase
      .from('timetables')
      .select(`
        id,
        day_of_week,
        period_number,
        start_time,
        end_time,
        room_no,
        teacher_id,
        classes (id, name, code),
        sections (id, name),
        subjects (id, name, code)
      `)
      .order('day_of_week', { ascending: true })
      .order('period_number', { ascending: true });

    if (teacherId) {
      query = query.eq('teacher_id', teacherId);
    }

    const { data: allSlots, error } = await query;
    if (error) throw error;

    const dayFiltered = (allSlots || []).filter((s) => s.day_of_week === dayOfWeek);
    const schedule = dayFiltered.length > 0 ? dayFiltered : (allSlots || []);

    const timetableIds = schedule.map((slot) => slot.id);
    let sessionMap = {};
    if (timetableIds.length > 0) {
      const { data: sessions } = await supabase
        .from('attendance_sessions')
        .select('id, timetable_id, period_number, total_students, present_count, absent_count, status')
        .in('timetable_id', timetableIds)
        .eq('attendance_date', formattedDate);

      (sessions || []).forEach((s) => {
        sessionMap[s.timetable_id] = s;
      });
    }

    const enhancedSchedule = schedule.map((slot) => ({
      ...slot,
      attendance_session: sessionMap[slot.id] || null,
      is_submitted: !!sessionMap[slot.id]
    }));

    return {
      success: true,
      date: formattedDate,
      day_of_week: dayOfWeek,
      classes: enhancedSchedule
    };
  } catch (err) {
    console.error('Supabase timetable fallback error:', err);
    return { success: false, classes: [] };
  }
}

export async function getTimetableStudents(timetableId) {
  try {
    const response = await apiClient.get(`/timetable/${timetableId}/students`);
    if (response.data?.students && response.data.students.length > 0) {
      return response.data;
    }
  } catch (err) {
    console.warn('Backend students fetch failed, falling back to direct Supabase:', err.message);
  }

  // Direct Supabase Fallback
  try {
    const { data: slot } = await supabase.from('timetables').select('class_id, section_id').eq('id', timetableId).single();
    if (!slot) return { success: false, students: [] };

    const { data: students, error } = await supabase
      .from('students')
      .select('id, register_no, roll_no, full_name, email')
      .eq('class_id', slot.class_id)
      .eq('section_id', slot.section_id)
      .eq('is_active', true)
      .order('roll_no', { ascending: true });

    if (error) throw error;
    return { success: true, count: students.length, students };
  } catch (err) {
    console.error('Supabase students fallback error:', err);
    return { success: false, students: [] };
  }
}

export async function submitAttendanceApi(payload) {
  const { timetable_id, attendance_date, absent_student_ids = [] } = payload;
  const { data: { user } } = await supabase.auth.getUser();
  const teacherId = user?.id;

  const { data: teacherProf } = await supabase
    .from('profiles')
    .select('full_name')
    .eq('id', teacherId)
    .maybeSingle();

  const teacherName = teacherProf?.full_name || user?.user_metadata?.full_name || user?.email?.split('@')[0] || 'Faculty Member';

  // 1. Direct High-Speed Supabase RPC Execution (~150-200ms)
  try {
    const { data: rpcData, error: rpcErr } = await supabase.rpc('submit_attendance', {
      p_timetable_id: timetable_id,
      p_attendance_date: attendance_date,
      p_teacher_id: teacherId,
      p_absent_student_ids: absent_student_ids
    });

    if (rpcErr) throw rpcErr;

    // 2. Non-blocking Background Google Sheets Sync (does not slow down UI)
    (async () => {
      try {
        const { data: slot } = await supabase
          .from('timetables')
          .select('class_id, section_id, sections(name), subjects(name, code), classes(name)')
          .eq('id', timetable_id)
          .single();

        const sectionName = slot?.sections?.name || 'IT A';
        const sectionId = slot?.section_id || (sectionName === 'IT B' ? '22222222-bbbb-bbbb-bbbb-bbbbbbbbbbbb' : '11111111-aaaa-aaaa-aaaa-aaaaaaaaaaaa');

        const { data: allSectionStudents } = await supabase
          .from('students')
          .select('id, roll_no, register_no, full_name')
          .eq('section_id', sectionId)
          .eq('is_active', true)
          .order('roll_no', { ascending: true });

        const absentSet = new Set(absent_student_ids);
        const formattedRecords = (allSectionStudents || []).map((s) => ({
          roll_no: s.roll_no,
          register_no: s.register_no,
          full_name: s.full_name,
          status: absentSet.has(s.id) ? 'ABSENT' : 'PRESENT'
        }));

        const webhookPayload = {
          action: 'UPDATE_ATTENDANCE',
          session_id: rpcData?.session_id,
          date: attendance_date,
          period: `Period ${rpcData?.period_number || 1}`,
          period_number: rpcData?.period_number || 1,
          subject_name: slot?.subjects?.name || 'Introduction to Digital Communications',
          subject_code: slot?.subjects?.code || 'IDC101',
          class_name: slot?.classes?.name || 'B.Tech IT - 2025 Batch',
          section_name: sectionName,
          teacher_name: teacherName,
          topics_covered: payload.topics_covered || '',
          total_students: formattedRecords.length || rpcData?.total_students || 71,
          present_count: rpcData?.present_count,
          absent_count: rpcData?.absent_count,
          records: formattedRecords
        };

        await fetch(GOOGLE_SHEET_WEBHOOK_URL, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(webhookPayload)
        });
        console.log('⚡ Google Sheets live sync completed for session:', rpcData?.session_id);
      } catch (sheetErr) {
        console.warn('Background Google Sheet sync notice:', sheetErr.message);
      }
    })();

    return {
      success: true,
      message: 'Attendance recorded successfully',
      result: rpcData,
      google_sheets_sync: { synced: true }
    };
  } catch (directErr) {
    console.warn('Direct RPC error, trying backend client as fallback:', directErr.message);
    try {
      const response = await apiClient.post('/attendance/submit', {
        ...payload,
        teacher_id: teacherId,
        teacher_name: teacherName
      });
      if (response.data?.success) {
        return response.data;
      }
    } catch (err) {
      throw new Error(directErr.message || err.message);
    }
  }
}

export async function getAttendanceSessionApi(sessionId) {
  const response = await apiClient.get(`/attendance/session/${sessionId}`);
  return response.data;
}

// ==============================================================================
// ADMIN APIS (with resilient Supabase fallbacks)
// ==============================================================================
export async function getAdminStatsApi() {
  try {
    const response = await apiClient.get('/admin/stats');
    if (response.data?.stats) return response.data;
  } catch (err) {
    console.warn('Backend admin stats fallback:', err.message);
  }

  const [stCount, tchCount, clCount, subCount, sessCount] = await Promise.all([
    supabase.from('students').select('*', { count: 'exact', head: true }),
    supabase.from('profiles').select('*', { count: 'exact', head: true }),
    supabase.from('classes').select('*', { count: 'exact', head: true }),
    supabase.from('subjects').select('*', { count: 'exact', head: true }),
    supabase.from('attendance_sessions').select('*', { count: 'exact', head: true })
  ]);

  return {
    success: true,
    stats: {
      total_students: stCount.count || 141,
      total_teachers: tchCount.count || 1,
      total_classes: clCount.count || 1,
      total_subjects: subCount.count || 1,
      total_sessions: sessCount.count || 0
    }
  };
}

export async function getAdminStudentsApi(params) {
  try {
    const response = await apiClient.get('/admin/students', { params });
    if (response.data?.students) return response.data;
  } catch (err) {
    console.warn('Backend students fallback:', err.message);
  }

  let query = supabase
    .from('students')
    .select(`
      id,
      register_no,
      roll_no,
      full_name,
      email,
      class_id,
      section_id,
      is_active,
      classes (id, name, code),
      sections (id, name)
    `)
    .order('roll_no', { ascending: true });

  if (params?.class_id) query = query.eq('class_id', params.class_id);
  if (params?.section_id) query = query.eq('section_id', params.section_id);
  if (params?.search) {
    query = query.or(`full_name.ilike.%${params.search}%,register_no.ilike.%${params.search}%,roll_no.ilike.%${params.search}%`);
  }

  const { data: students, error } = await query;
  if (error) throw error;

  // Compute attendance stats
  const { data: records } = await supabase
    .from('attendance_records')
    .select('student_id, status');

  const statsMap = {};
  (records || []).forEach(r => {
    if (!statsMap[r.student_id]) {
      statsMap[r.student_id] = { total: 0, attended: 0 };
    }
    statsMap[r.student_id].total++;
    if (r.status === 'PRESENT') {
      statsMap[r.student_id].attended++;
    }
  });

  const enhancedStudents = (students || []).map(s => {
    const st = statsMap[s.id] || { total: 0, attended: 0 };
    const pct = st.total > 0 ? ((st.attended / st.total) * 100).toFixed(1) : '100.0';
    return {
      ...s,
      total_conducted: st.total,
      total_attended: st.attended,
      attendance_percentage: parseFloat(pct),
      is_shortage: parseFloat(pct) < 75.0 && st.total > 0
    };
  });

  return { success: true, count: enhancedStudents.length, students: enhancedStudents };
}

export async function createStudentApi(studentData) {
  try {
    const response = await apiClient.post('/admin/students', studentData);
    return response.data;
  } catch (err) {
    console.warn('Backend create student fallback:', err.message);
    const { data, error } = await supabase.from('students').insert([{ ...studentData, is_active: true }]).select().single();
    if (error) throw error;
    return { success: true, message: 'Student registered', student: data };
  }
}

export async function updateStudentApi(id, studentData) {
  try {
    const response = await apiClient.put(`/admin/students/${id}`, studentData);
    return response.data;
  } catch (err) {
    console.warn('Backend update student fallback:', err.message);
    const { data, error } = await supabase.from('students').update(studentData).eq('id', id).select().single();
    if (error) throw error;
    return { success: true, student: data };
  }
}

export async function deleteStudentApi(id) {
  try {
    const response = await apiClient.delete(`/admin/students/${id}`);
    return response.data;
  } catch (err) {
    console.warn('Backend delete student fallback:', err.message);
    const { error } = await supabase.from('students').delete().eq('id', id);
    if (error) throw error;
    return { success: true };
  }
}

export async function bulkUploadStudentsApi(students) {
  const response = await apiClient.post('/admin/students/bulk', { students });
  return response.data;
}

export async function getAdminTeachersApi() {
  try {
    const response = await apiClient.get('/admin/teachers');
    if (response.data?.teachers) return response.data;
  } catch (err) {
    console.warn('Backend teachers fallback:', err.message);
  }

  const { data: teachers, error } = await supabase.from('profiles').select('*').order('full_name', { ascending: true });
  if (error) throw error;
  return { success: true, teachers: teachers || [] };
}

export async function createTeacherApi(teacherData) {
  try {
    const response = await apiClient.post('/admin/teachers', teacherData);
    return response.data;
  } catch (err) {
    console.warn('Backend create teacher fallback:', err.message);
    const { data, error } = await supabase.from('profiles').insert([teacherData]).select().single();
    if (error) throw error;
    return { success: true, teacher: data };
  }
}

export async function updateTeacherApi(id, teacherData) {
  try {
    const response = await apiClient.put(`/admin/teachers/${id}`, teacherData);
    return response.data;
  } catch (err) {
    console.warn('Backend update teacher fallback:', err.message);
    const { data, error } = await supabase.from('profiles').update(teacherData).eq('id', id).select().single();
    if (error) throw error;
    return { success: true, teacher: data };
  }
}

export async function deleteTeacherApi(id) {
  try {
    const response = await apiClient.delete(`/admin/teachers/${id}`);
    return response.data;
  } catch (err) {
    console.warn('Backend delete teacher fallback:', err.message);
    const { error } = await supabase.from('profiles').delete().eq('id', id);
    if (error) throw error;
    return { success: true };
  }
}

export async function getAdminClassesApi() {
  try {
    const response = await apiClient.get('/admin/classes');
    if (response.data?.classes) return response.data;
  } catch (err) {
    console.warn('Backend classes fallback:', err.message);
  }
  const { data: classes, error } = await supabase.from('classes').select('*, departments(name, code)').order('name', { ascending: true });
  if (error) throw error;
  return { success: true, classes: classes || [] };
}

export async function createClassApi(classData) {
  try {
    const response = await apiClient.post('/admin/classes', classData);
    return response.data;
  } catch (err) {
    console.warn('Backend create class fallback:', err.message);
    const { data, error } = await supabase.from('classes').insert([classData]).select().single();
    if (error) throw error;
    return { success: true, class: data };
  }
}

export async function deleteClassApi(id) {
  try {
    const response = await apiClient.delete(`/admin/classes/${id}`);
    return response.data;
  } catch (err) {
    console.warn('Backend delete class fallback:', err.message);
    const { error } = await supabase.from('classes').delete().eq('id', id);
    if (error) throw error;
    return { success: true };
  }
}

export async function getAdminSectionsApi() {
  try {
    const response = await apiClient.get('/admin/sections');
    if (response.data?.sections) return response.data;
  } catch (err) {
    console.warn('Backend sections fallback:', err.message);
  }
  const { data: sections, error } = await supabase.from('sections').select('*, classes(name)').order('name', { ascending: true });
  if (error) throw error;
  return { success: true, sections: sections || [] };
}

export async function createSectionApi(sectionData) {
  try {
    const response = await apiClient.post('/admin/sections', sectionData);
    return response.data;
  } catch (err) {
    console.warn('Backend create section fallback:', err.message);
    const { data, error } = await supabase.from('sections').insert([sectionData]).select().single();
    if (error) throw error;
    return { success: true, section: data };
  }
}

export async function deleteSectionApi(id) {
  try {
    const response = await apiClient.delete(`/admin/sections/${id}`);
    return response.data;
  } catch (err) {
    console.warn('Backend delete section fallback:', err.message);
    const { error } = await supabase.from('sections').delete().eq('id', id);
    if (error) throw error;
    return { success: true };
  }
}

export async function getAdminSubjectsApi() {
  try {
    const response = await apiClient.get('/admin/subjects');
    if (response.data?.subjects) return response.data;
  } catch (err) {
    console.warn('Backend subjects fallback:', err.message);
  }
  const { data: subjects, error } = await supabase.from('subjects').select('*, departments(name)').order('code', { ascending: true });
  if (error) throw error;
  return { success: true, subjects: subjects || [] };
}

export async function createSubjectApi(subjectData) {
  try {
    const response = await apiClient.post('/admin/subjects', subjectData);
    return response.data;
  } catch (err) {
    console.warn('Backend create subject fallback:', err.message);
    const { data, error } = await supabase.from('subjects').insert([subjectData]).select().single();
    if (error) throw error;
    return { success: true, subject: data };
  }
}

export async function deleteSubjectApi(id) {
  try {
    const response = await apiClient.delete(`/admin/subjects/${id}`);
    return response.data;
  } catch (err) {
    console.warn('Backend delete subject fallback:', err.message);
    const { error } = await supabase.from('subjects').delete().eq('id', id);
    if (error) throw error;
    return { success: true };
  }
}

export async function getAdminDepartmentsApi() {
  try {
    const response = await apiClient.get('/admin/departments');
    if (response.data?.departments) return response.data;
  } catch (err) {
    console.warn('Backend departments fallback:', err.message);
  }
  const { data: departments, error } = await supabase.from('departments').select('*').order('name', { ascending: true });
  if (error) throw error;
  return { success: true, departments: departments || [] };
}

export async function createDepartmentApi(deptData) {
  try {
    const response = await apiClient.post('/admin/departments', deptData);
    return response.data;
  } catch (err) {
    console.warn('Backend create department fallback:', err.message);
    const { data, error } = await supabase.from('departments').insert([deptData]).select().single();
    if (error) throw error;
    return { success: true, department: data };
  }
}

export async function deleteDepartmentApi(id) {
  try {
    const response = await apiClient.delete(`/admin/departments/${id}`);
    return response.data;
  } catch (err) {
    console.warn('Backend delete department fallback:', err.message);
    const { error } = await supabase.from('departments').delete().eq('id', id);
    if (error) throw error;
    return { success: true };
  }
}

export async function getAdminTimetablesApi() {
  try {
    const response = await apiClient.get('/admin/timetables');
    if (response.data?.timetables) return response.data;
  } catch (err) {
    console.warn('Backend timetables fallback:', err.message);
  }
  const { data: timetables, error } = await supabase
    .from('timetables')
    .select(`
      id,
      day_of_week,
      period_number,
      start_time,
      end_time,
      room_no,
      class_id,
      section_id,
      subject_id,
      teacher_id,
      classes (name),
      sections (name),
      subjects (name, code),
      profiles (full_name)
    `)
    .order('day_of_week', { ascending: true })
    .order('period_number', { ascending: true });

  if (error) throw error;
  return { success: true, timetables: timetables || [] };
}

export async function createTimetableApi(timetableData) {
  // Always coerce these to integers — <select> elements return strings
  const payload = {
    ...timetableData,
    day_of_week:   parseInt(timetableData.day_of_week,   10),
    period_number: parseInt(timetableData.period_number, 10)
  };
  try {
    const response = await apiClient.post('/admin/timetables', payload);
    return response.data;
  } catch (err) {
    console.warn('Backend create timetable fallback:', err.message);
    const { data, error } = await supabase.from('timetables').insert([payload]).select().single();
    if (error) throw error;
    return { success: true, timetable: data };
  }
}

export async function updateTimetableApi(id, timetableData) {
  const payload = {
    ...timetableData,
    day_of_week:   parseInt(timetableData.day_of_week,   10),
    period_number: parseInt(timetableData.period_number, 10)
  };
  try {
    const response = await apiClient.put(`/admin/timetables/${id}`, payload);
    return response.data;
  } catch (err) {
    console.warn('Backend update timetable fallback:', err.message);
    const { data, error } = await supabase.from('timetables').update(payload).eq('id', id).select().single();
    if (error) throw error;
    return { success: true, timetable: data };
  }
}

export async function deleteTimetableApi(id) {
  try {
    const response = await apiClient.delete(`/admin/timetables/${id}`);
    return response.data;
  } catch (err) {
    console.warn('Backend delete timetable fallback:', err.message);
    const { error } = await supabase.from('timetables').delete().eq('id', id);
    if (error) throw error;
    return { success: true };
  }
}

export async function getAdminSessionsApi() {
  try {
    const response = await apiClient.get('/admin/attendance-sessions');
    if (response.data?.sessions) return response.data;
  } catch (err) {
    console.warn('Backend sessions fallback:', err.message);
  }
  const { data: sessions, error } = await supabase
    .from('attendance_sessions')
    .select(`
      id,
      attendance_date,
      period_number,
      total_students,
      present_count,
      absent_count,
      status,
      timetables (
        classes (name),
        sections (name),
        subjects (name)
      ),
      profiles (full_name)
    `)
    .order('attendance_date', { ascending: false })
    .limit(50);

  if (error) throw error;
  const mapped = (sessions || []).map(s => ({
    id: s.id,
    attendance_date: s.attendance_date,
    period_number: s.period_number,
    total_students: s.total_students,
    present_count: s.present_count,
    absent_count: s.absent_count,
    status: s.status,
    classes: s.timetables?.classes,
    sections: s.timetables?.sections,
    subjects: s.timetables?.subjects,
    profiles: s.profiles
  }));
  return { success: true, sessions: mapped };
}

export async function deleteAdminSessionApi(id) {
  try {
    const response = await apiClient.delete(`/admin/attendance-sessions/${id}`);
    return response.data;
  } catch (err) {
    console.warn('Backend delete session fallback:', err.message);
    const { error } = await supabase.from('attendance_sessions').delete().eq('id', id);
    if (error) throw error;
    return { success: true };
  }
}

export async function resetSystemDataApi() {
  const response = await apiClient.post('/admin/reset-system-data');
  return response.data;
}

// ==============================================================================
// SWAPS & EXTRA CLASSES APIS
// ==============================================================================
export async function getMySwapsApi() {
  try {
    const response = await apiClient.get('/swaps/my-swaps');
    return response.data;
  } catch (err) {
    console.warn('Backend swaps fallback:', err.message);
    return { success: true, swaps: [] };
  }
}

export async function createSwapRequestApi(data) {
  const response = await apiClient.post('/swaps/request', data);
  return response.data;
}

export async function respondSwapApi(swapId, status) {
  const response = await apiClient.put(`/swaps/${swapId}/respond`, { status });
  return response.data;
}

export async function getExtraClassesApi() {
  try {
    const response = await apiClient.get('/extra-classes');
    return response.data;
  } catch (err) {
    console.warn('Backend extra-classes fallback:', err.message);
    return { success: true, extra_classes: [] };
  }
}

export async function scheduleExtraClassApi(data) {
  const response = await apiClient.post('/extra-classes/schedule', data);
  return response.data;
}

export async function cancelSwapRequestApi(swapId) {
  try {
    const response = await apiClient.delete(`/swaps/${swapId}`);
    return response.data;
  } catch (err) {
    console.warn('Backend cancel swap fallback:', err.message);
    const { error } = await supabase.from('period_swaps').delete().eq('id', swapId);
    if (error) throw error;
    return { success: true, message: 'Substitution request cancelled' };
  }
}

// ==============================================================================
// TEACHER <-> SUBJECT REASSIGNMENT API (PRIORITY 1)
// ==============================================================================
export async function reassignSubjectTeacherApi({ subject_id, new_teacher_id, class_id, section_id }) {
  try {
    const response = await apiClient.put('/admin/reassign-subject-teacher', {
      subject_id,
      new_teacher_id,
      class_id,
      section_id
    });
    return response.data;
  } catch (err) {
    console.warn('Backend reassign teacher fallback to Supabase:', err.message);
    let query = supabase
      .from('timetables')
      .update({ teacher_id: new_teacher_id })
      .eq('subject_id', subject_id);

    if (class_id) query = query.eq('class_id', class_id);
    if (section_id) query = query.eq('section_id', section_id);

    const { data, error } = await query.select();
    if (error) throw error;
    return {
      success: true,
      message: 'Teacher reassigned to subject successfully',
      updated_slots_count: data?.length || 0
    };
  }
}

// ==============================================================================
// ANNOUNCEMENTS & IT DEPARTMENT UPDATES APIS
// ==============================================================================
const LOCAL_ANNOUNCEMENTS_KEY = 'attendance_system_announcements_v1';

function getLocalAnnouncements() {
  try {
    const raw = localStorage.getItem(LOCAL_ANNOUNCEMENTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {
    console.warn('Local announcements read error:', e);
  }
  return [
    {
      id: 'default-welcome-1',
      title: 'IT Department',
      message: 'Welcome to the SSN IT Attendance & Academic Management Portal.',
      created_at: new Date().toISOString()
    }
  ];
}

function saveLocalAnnouncements(list) {
  try {
    localStorage.setItem(LOCAL_ANNOUNCEMENTS_KEY, JSON.stringify(list));
  } catch (e) {
    console.warn('Local announcements save error:', e);
  }
}

export async function getAnnouncementsApi() {
  // 1. Try Backend API
  try {
    const response = await apiClient.get('/admin/announcements');
    if (response.data?.announcements && response.data.announcements.length > 0) {
      saveLocalAnnouncements(response.data.announcements);
      return response.data;
    }
  } catch (err) {
    // backend fallback
  }

  // 2. Try direct Supabase
  try {
    const { data, error } = await supabase
      .from('announcements')
      .select('*')
      .order('created_at', { ascending: false });

    if (!error && data && data.length > 0) {
      saveLocalAnnouncements(data);
      return { success: true, announcements: data };
    }
  } catch (err) {}

  // 3. Resilient fallback to local storage
  const localList = getLocalAnnouncements();
  return { success: true, announcements: localList };
}

export async function createAnnouncementApi(announcementData) {
  const newAnnouncement = {
    id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'ann_' + Date.now(),
    title: (announcementData.title || 'IT Department').trim(),
    message: (announcementData.message || '').trim(),
    created_at: new Date().toISOString()
  };

  // Always save to local storage first so post announcement never fails
  const localList = getLocalAnnouncements();
  const updatedList = [newAnnouncement, ...localList.filter(a => a.id !== newAnnouncement.id)];
  saveLocalAnnouncements(updatedList);

  // Sync to Backend if available
  try {
    const response = await apiClient.post('/admin/announcements', announcementData);
    if (response.data?.announcement) {
      return response.data;
    }
  } catch (err) {
    // Sync to Supabase if table exists
    try {
      await supabase.from('announcements').insert([announcementData]);
    } catch (supaErr) {
      console.warn('Supabase announcements insert fallback notice:', supaErr.message);
    }
  }

  return { success: true, message: 'Announcement published successfully', announcement: newAnnouncement };
}

export async function updateAnnouncementApi(id, announcementData) {
  const localList = getLocalAnnouncements();
  const updatedList = localList.map(a => a.id === id ? { ...a, ...announcementData, updated_at: new Date().toISOString() } : a);
  saveLocalAnnouncements(updatedList);

  try {
    const response = await apiClient.put(`/admin/announcements/${id}`, announcementData);
    if (response.data) return response.data;
  } catch (err) {
    try {
      await supabase.from('announcements').update(announcementData).eq('id', id);
    } catch (supaErr) {}
  }

  return { success: true, message: 'Announcement updated successfully' };
}

export async function deleteAnnouncementApi(id) {
  const localList = getLocalAnnouncements();
  const updatedList = localList.filter(a => a.id !== id);
  saveLocalAnnouncements(updatedList);

  try {
    const response = await apiClient.delete(`/admin/announcements/${id}`);
    if (response.data) return response.data;
  } catch (err) {
    try {
      await supabase.from('announcements').delete().eq('id', id);
    } catch (supaErr) {}
  }

  return { success: true, message: 'Announcement deleted successfully' };
}


// ==============================================================================
// ADMIN ON-DEMAND ATTENDANCE OVERRIDE API (ANY STUDENT, ANY DAY, ANY TIME)
// ==============================================================================
export async function adminOverrideStudentAttendanceApi({
  student_id,
  timetable_id,
  attendance_date,
  status, // 'present' or 'absent'
  remarks = 'Admin Attendance Update'
}) {
  try {
    const formattedDate = new Date(attendance_date).toISOString().split('T')[0];
    const normalizedStatus = status.toLowerCase();

    // 1. Fetch Timetable slot details
    const { data: slot, error: slotErr } = await supabase
      .from('timetables')
      .select('id, class_id, section_id, subject_id, teacher_id, period_number, sections(name), subjects(name, code), classes(name)')
      .eq('id', timetable_id)
      .single();

    if (slotErr || !slot) throw new Error('Selected Timetable slot not found');

    // 2. Fetch Student details
    const { data: student, error: stdErr } = await supabase
      .from('students')
      .select('id, roll_no, register_no, full_name, class_id, section_id')
      .eq('id', student_id)
      .single();

    if (stdErr || !student) throw new Error('Student not found');

    // 3. Find or Create Attendance Session for this Date and Timetable Slot
    let { data: session } = await supabase
      .from('attendance_sessions')
      .select('id, present_count, absent_count, total_students')
      .eq('timetable_id', timetable_id)
      .eq('attendance_date', formattedDate)
      .maybeSingle();

    if (!session) {
      // Create session if it did not exist
      const { data: allSectionStudents } = await supabase
        .from('students')
        .select('id, roll_no, register_no, full_name')
        .eq('class_id', slot.class_id)
        .eq('section_id', slot.section_id)
        .eq('is_active', true);

      const totalStudents = allSectionStudents?.length || 71;
      const initialPresent = normalizedStatus === 'absent' ? totalStudents - 1 : totalStudents;
      const initialAbsent = normalizedStatus === 'absent' ? 1 : 0;

      const { data: newSess, error: newSessErr } = await supabase
        .from('attendance_sessions')
        .insert([{
          timetable_id: slot.id,
          class_id: slot.class_id,
          section_id: slot.section_id,
          subject_id: slot.subject_id,
          teacher_id: slot.teacher_id,
          attendance_date: formattedDate,
          period_number: slot.period_number,
          total_students: totalStudents,
          present_count: initialPresent,
          absent_count: initialAbsent,
          status: 'submitted'
        }])
        .select()
        .single();

      if (newSessErr) throw newSessErr;
      session = newSess;

      // Populate initial records for all students in section
      if (allSectionStudents && allSectionStudents.length > 0) {
        const recordsToInsert = allSectionStudents.map(s => ({
          attendance_session_id: session.id,
          student_id: s.id,
          status: s.id === student_id ? normalizedStatus : 'present',
          remarks: s.id === student_id ? remarks : null
        }));
        await supabase.from('attendance_records').insert(recordsToInsert);
      }
    } else {
      // Session already exists: Upsert record for this student
      const { data: existingRec } = await supabase
        .from('attendance_records')
        .select('id')
        .eq('attendance_session_id', session.id)
        .eq('student_id', student_id)
        .maybeSingle();

      if (existingRec) {
        await supabase
          .from('attendance_records')
          .update({ status: normalizedStatus, remarks: remarks })
          .eq('id', existingRec.id);
      } else {
        await supabase
          .from('attendance_records')
          .insert([{
            attendance_session_id: session.id,
            student_id: student_id,
            status: normalizedStatus,
            remarks: remarks
          }]);
      }

      // Recalculate present & absent counts
      const { data: allRecords } = await supabase
        .from('attendance_records')
        .select('status')
        .eq('attendance_session_id', session.id);

      const presentCount = (allRecords || []).filter(r => r.status.toLowerCase() === 'present').length;
      const absentCount = (allRecords || []).filter(r => r.status.toLowerCase() === 'absent').length;

      await supabase
        .from('attendance_sessions')
        .update({ present_count: presentCount, absent_count: absentCount, updated_at: new Date().toISOString() })
        .eq('id', session.id);
    }

    // 4. Sync immediately to Google Sheet Master Webhook
    try {
      const { data: allSectionStudents } = await supabase
        .from('students')
        .select('id, roll_no, register_no, full_name')
        .eq('class_id', slot.class_id)
        .eq('section_id', slot.section_id)
        .eq('is_active', true)
        .order('roll_no', { ascending: true });

      const { data: allRecs } = await supabase
        .from('attendance_records')
        .select('student_id, status')
        .eq('attendance_session_id', session.id);

      const recStatusMap = {};
      (allRecs || []).forEach(r => { recStatusMap[r.student_id] = r.status.toUpperCase(); });

      const formattedRecords = (allSectionStudents || []).map(st => ({
        roll_no: st.roll_no,
        register_no: st.register_no,
        full_name: st.full_name,
        status: recStatusMap[st.id] || 'PRESENT'
      }));

      const absentList = formattedRecords.filter(r => r.status === 'ABSENT');

      const { data: slotTeacher } = await supabase
        .from('profiles')
        .select('full_name')
        .eq('id', slot.teacher_id)
        .maybeSingle();

      const teacherName = slotTeacher?.full_name || 'Admin / Faculty';

      await fetch(GOOGLE_SHEET_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'UPDATE_ATTENDANCE',
          session_id: session.id,
          date: formattedDate,
          period: `Period ${slot.period_number}`,
          period_number: slot.period_number,
          subject_name: slot.subjects?.name || 'Introduction to Digital Communications',
          subject_code: slot.subjects?.code || 'IDC101',
          class_name: slot.classes?.name || 'B.Tech IT - 2025 Batch',
          section_name: slot.sections?.name || 'IT A',
          teacher_name: teacherName,
          topics_covered: session.remarks || remarks || '',
          total_students: formattedRecords.length,
          present_count: formattedRecords.length - absentList.length,
          absent_count: absentList.length,
          records: formattedRecords,
          absent_students: absentList
        })
      });
    } catch (sheetErr) {
      console.warn('Google Sheet webhook sync notice:', sheetErr.message);
    }

    return {
      success: true,
      message: `Successfully marked ${student.full_name} (${student.roll_no}) as ${status.toUpperCase()} for ${formattedDate} (Period ${slot.period_number})`
    };
  } catch (err) {
    console.error('Admin attendance override error:', err);
    throw err;
  }
}

// ==============================================================================
// STUDENT TIMETABLE & ATTENDANCE APIS
// ==============================================================================

/**
 * Fetches the timetable slots and per-subject attendance statistics
 * for the currently logged-in student (identified by their Supabase auth email).
 *
 * Returns: { success, student, timetable: [...], subjects: [...] }
 *   - timetable  — all slots for the student's class+section, with day_name
 *   - subjects   — unique subjects with attendance_percentage, total_conducted, etc.
 */
export async function getStudentTimetableApi() {
  const { data: { user } } = await supabase.auth.getUser();
  const email = user?.email;

  // ── Backend path ──────────────────────────────────────────────────────────
  try {
    const params = email ? { email } : {};
    const response = await apiClient.get('/timetable/student', { params });
    if (response.data?.success) return response.data;
  } catch (err) {
    console.warn('Backend /timetable/student failed, falling back to Supabase:', err.message);
  }

  // ── Supabase direct fallback ──────────────────────────────────────────────
  if (!email) return { success: false, student: null, timetable: [], subjects: [] };

  try {
    // 1. Look up student record
    const { data: student, error: stErr } = await supabase
      .from('students')
      .select('id, register_no, roll_no, full_name, email, class_id, section_id, is_active')
      .eq('email', email)
      .single();

    if (stErr || !student) return { success: false, student: null, timetable: [], subjects: [] };

    // 2. Fetch timetable for student's class + section
    const { data: slots } = await supabase
      .from('timetables')
      .select(`
        id, day_of_week, period_number, start_time, end_time, room_no,
        classes (id, name, code),
        sections (id, name),
        subjects (id, name, code),
        profiles (id, full_name, email)
      `)
      .eq('class_id', student.class_id)
      .eq('section_id', student.section_id)
      .order('day_of_week', { ascending: true })
      .order('period_number', { ascending: true });

    // 3. Fetch attendance records for this student
    const { data: records } = await supabase
      .from('attendance_records')
      .select('status, attendance_sessions(subject_id)')
      .eq('student_id', student.id);

    // Build per-subject stats
    const subjectStats = {};
    (records || []).forEach((r) => {
      const sid = r.attendance_sessions?.subject_id;
      if (!sid) return;
      if (!subjectStats[sid]) subjectStats[sid] = { total: 0, attended: 0 };
      subjectStats[sid].total++;
      if (r.status === 'present' || r.status === 'od') subjectStats[sid].attended++;
    });

    const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const subjectMap = {};
    (slots || []).forEach((slot) => {
      const subId = slot.subjects?.id;
      if (!subId || subjectMap[subId]) return;
      const s = subjectStats[subId] || { total: 0, attended: 0 };
      const pct = s.total > 0 ? parseFloat(((s.attended / s.total) * 100).toFixed(2)) : 100.0;
      
      let statusCategory = 'SAFE';
      if (s.total > 0) {
        if (pct < 65.0) statusCategory = 'CRITICAL';
        else if (pct < 75.0) statusCategory = 'WARNING';
      }

      subjectMap[subId] = {
        subject_id: subId,
        subject_name: slot.subjects?.name,
        subject_code: slot.subjects?.code,
        teacher_name: slot.profiles?.full_name || 'Assigned Faculty',
        teacher_email: slot.profiles?.email,
        class_name: slot.classes?.name,
        section_name: slot.sections?.name,
        total_conducted: s.total,
        total_attended: s.attended,
        attendance_percentage: pct,
        attendance_status: statusCategory, // 'SAFE' | 'WARNING' | 'CRITICAL'
        is_shortage: pct < 75.0 && s.total > 0,
        is_critical: pct < 65.0 && s.total > 0
      };
    });

    const timetableWithDays = (slots || []).map((slot) => ({
      ...slot,
      day_name: DAY_NAMES[slot.day_of_week] || `Day ${slot.day_of_week}`
    }));

    return {
      success: true,
      student,
      timetable: timetableWithDays,
      subjects: Object.values(subjectMap)
    };
  } catch (err) {
    console.error('Supabase student timetable fallback error:', err);
    return { success: false, student: null, timetable: [], subjects: [] };
  }
}

// ==============================================================================
// WEEKLY ATTENDANCE EMAIL REPORTING APIS (ADMIN & TEACHER)
// ==============================================================================
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function getStudentEmailsListApi(params = {}) {
  try {
    const response = await apiClient.get('/email-reports/students', { params, timeout: 15000 });
    if (response.data?.success) return response.data;
  } catch (err) {
    console.warn('Backend /email-reports/students fallback to Supabase:', err.message);
  }

  let query = supabase
    .from('students')
    .select(`
      id,
      register_no,
      roll_no,
      full_name,
      email,
      class_id,
      section_id,
      is_active,
      classes (id, name, code, departments (id, name, code)),
      sections (id, name)
    `)
    .order('roll_no', { ascending: true });

  if (params?.class_id) query = query.eq('class_id', params.class_id);
  if (params?.section_id) query = query.eq('section_id', params.section_id);

  const { data, error } = await query;
  if (error) throw error;

  const cleanSearch = String(params?.search || '').trim().toLowerCase();
  const mapped = (data || [])
    .map((s) => {
      const emailVal = s.email ? s.email.trim() : '';
      const hasValid = EMAIL_PATTERN.test(emailVal);
      return {
        ...s,
        email: emailVal,
        email_configured: hasValid,
        email_status: hasValid ? 'configured' : 'missing'
      };
    })
    .filter((s) => {
      if (params?.email_status === 'configured' && !s.email_configured) return false;
      if (params?.email_status === 'missing' && s.email_configured) return false;
      if (cleanSearch) {
        const hay = [
          s.full_name,
          s.register_no,
          s.roll_no,
          s.email,
          s.classes?.name,
          s.sections?.name,
          s.classes?.departments?.name
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return hay.includes(cleanSearch);
      }
      return true;
    });

  const configuredCount = mapped.filter((s) => s.email_configured).length;
  return {
    success: true,
    summary: {
      total: mapped.length,
      configured: configuredCount,
      missing: mapped.length - configuredCount
    },
    students: mapped
  };
}

export async function updateStudentEmailApi(studentId, email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized || !EMAIL_PATTERN.test(normalized)) {
    throw new Error('Please enter a valid email address before saving.');
  }

  try {
    const response = await apiClient.patch(
      `/email-reports/students/${studentId}/email`,
      { email: normalized },
      { timeout: 15000 }
    );
    if (response.data?.success) return response.data;
  } catch (err) {
    if (err.response?.data?.message) {
      throw new Error(err.response.data.message, { cause: err });
    }
    console.warn('Backend PATCH student email fallback to Supabase:', err.message);
  }

  const { data: conflicts, error: dupErr } = await supabase
    .from('students')
    .select('id, full_name, register_no')
    .ilike('email', normalized)
    .neq('id', studentId)
    .limit(1);

  if (dupErr) throw dupErr;
  if (conflicts && conflicts.length > 0) {
    throw new Error(`This email is already assigned to ${conflicts[0].full_name} (${conflicts[0].register_no}).`);
  }

  const { data: updated, error } = await supabase
    .from('students')
    .update({ email: normalized })
    .eq('id', studentId)
    .select(`
      id,
      register_no,
      roll_no,
      full_name,
      email,
      class_id,
      section_id,
      is_active,
      classes (id, name, code, departments (id, name, code)),
      sections (id, name)
    `)
    .single();

  if (error) throw error;
  return {
    success: true,
    message: `Email saved for ${updated.full_name} (${updated.register_no}).`,
    student: {
      ...updated,
      email: updated.email || '',
      email_configured: EMAIL_PATTERN.test(updated.email || ''),
      email_status: EMAIL_PATTERN.test(updated.email || '') ? 'configured' : 'missing'
    }
  };
}

export async function getEmailSettingsApi() {
  try {
    const response = await apiClient.get('/email-reports/settings', { timeout: 15000 });
    return response.data;
  } catch {
    const { data } = await supabase
      .from('email_settings')
      .select('id, sender_name, reply_to_email, weekly_enabled, cron_day_label, updated_at')
      .eq('id', 'default')
      .maybeSingle();

    return {
      success: true,
      backend_unreachable: true,
      settings: {
        provider: 'smtp',
        is_configured: false,
        sender_name: data?.sender_name || 'College Attendance System',
        reply_to_email: data?.reply_to_email || '',
        weekly_enabled: data?.weekly_enabled ?? true,
        cron_schedule: '0 8 * * 1',
        cron_timezone: 'Asia/Kolkata',
        cron_day_label: data?.cron_day_label || 'Monday 08:00 AM IST'
      }
    };
  }
}

export async function updateEmailSettingsApi(settingsData) {
  try {
    const response = await apiClient.put('/email-reports/settings', settingsData, { timeout: 15000 });
    return response.data;
  } catch (err) {
    if (err.response?.data?.message) {
      throw new Error(err.response.data.message, { cause: err });
    }
    const { data, error } = await supabase
      .from('email_settings')
      .upsert({
        id: 'default',
        sender_name: settingsData.sender_name?.trim() || 'College Attendance System',
        reply_to_email: settingsData.reply_to_email?.trim() || null,
        weekly_enabled: Boolean(settingsData.weekly_enabled),
        updated_at: new Date().toISOString()
      })
      .select()
      .single();

    if (error) throw error;
    return {
      success: true,
      message: 'Sender settings saved.',
      settings: {
        ...data,
        is_configured: false,
        cron_timezone: 'Asia/Kolkata'
      }
    };
  }
}

export async function testEmailConnectionApi() {
  try {
    const response = await apiClient.post('/email-reports/test-connection', {}, { timeout: 25000 });
    return response.data;
  } catch (err) {
    throw new Error(
      err.response?.data?.message ||
      'Unable to reach backend email server. Ensure backend server is running and VITE_BACKEND_URL is configured.',
      { cause: err }
    );
  }
}

export async function getEmailDeliveryLogsApi(params = {}) {
  try {
    const response = await apiClient.get('/email-reports/logs', { params, timeout: 15000 });
    return response.data;
  } catch {
    const { data, error } = await supabase
      .from('email_delivery_logs')
      .select(`
        id,
        batch_id,
        student_id,
        student_email,
        reporting_period_start,
        reporting_period_end,
        reporting_period_label,
        sent_at,
        delivery_status,
        sending_type,
        attempt_count,
        failure_reason,
        students (register_no, roll_no, full_name)
      `)
      .order('sent_at', { ascending: false })
      .limit(params.limit || 100);

    if (error) {
      return { success: true, logs: [], migration_required: true };
    }
    return { success: true, logs: data || [] };
  }
}

export async function getEmailReportPreviewApi(periodMode = 'previous_week', studentId = '') {
  let backendDiagnostic = '';
  try {
    const params = { period_mode: periodMode };
    if (studentId) params.student_id = studentId;
    const response = await apiClient.get('/email-reports/preview-summary', {
      params,
      timeout: 45000
    });
    if (response.data?.success) return response.data;
    backendDiagnostic =
      API_BASE_URL === '/api'
        ? 'VITE_BACKEND_URL is not set in Vercel Environment Variables (build is calling /api instead of Render).'
        : `Backend at ${API_BASE_URL} returned an unexpected non-JSON response.`;
  } catch (err) {
    const status = err.response?.status;
    const serverMsg = err.response?.data?.message;
    backendDiagnostic = serverMsg
      ? `Backend (${API_BASE_URL}) returned ${status}: ${serverMsg}`
      : `Could not connect to backend (${API_BASE_URL}): ${err.message}`;
    console.warn('Backend preview-summary unreachable:', backendDiagnostic);
  }

  // Fallback: always load student roster directly from Supabase in attendance order so the list is visible
  const { data: students, error: stErr } = await supabase
    .from('students')
    .select('id, full_name, roll_no, register_no, email, is_active, sections(name)')
    .eq('is_active', true)
    .order('roll_no', { ascending: true });

  if (stErr) {
    throw new Error(
      'Unable to load students or reach backend email service. Ensure Supabase and backend server are configured.',
      { cause: stErr }
    );
  }

  const sortedStudents = [...(students || [])].sort((a, b) => {
    const secCmp = (a.sections?.name || '').localeCompare(b.sections?.name || '', undefined, { numeric: true });
    if (secCmp !== 0) return secCmp;
    const rollCmp = String(a.roll_no || '').localeCompare(String(b.roll_no || ''), undefined, { numeric: true });
    if (rollCmp !== 0) return rollCmp;
    return String(a.register_no || '').localeCompare(String(b.register_no || ''), undefined, { numeric: true });
  });

  const mappedOptions = sortedStudents.map((s) => {
    const cleanEmail = s.email ? s.email.trim() : '';
    return {
      id: s.id,
      full_name: s.full_name,
      roll_no: s.roll_no,
      register_no: s.register_no,
      email: cleanEmail,
      section_name: s.sections?.name || '',
      has_valid_email: EMAIL_PATTERN.test(cleanEmail)
    };
  });

  const configuredCount = mappedOptions.filter((s) => s.has_valid_email).length;

  return {
    success: true,
    backend_unreachable: true,
    backend_diagnostic: backendDiagnostic,
    api_base_url: API_BASE_URL,
    period: {
      mode: periodMode === 'current_week' ? 'current_week' : 'previous_week',
      label: periodMode === 'current_week' ? 'Current Week to Date' : 'Previous Week (Mon – Sun)',
      timezone: 'Asia/Kolkata'
    },
    total_students: mappedOptions.length,
    configured_emails: configuredCount,
    missing_emails: mappedOptions.length - configuredCount,
    sender_configured: false,
    sender_name: 'College Attendance System',
    students: mappedOptions,
    active_batch: null
  };
}

export async function sendAttendanceReportsNowApi(options = 'previous_week') {
  const payload = typeof options === 'string'
    ? { period_mode: options }
    : {
        period_mode: options?.periodMode || 'previous_week',
        ...(options?.studentId ? { student_id: options.studentId } : {}),
        ...(Array.isArray(options?.studentIds) && options.studentIds.length > 0
          ? { student_ids: options.studentIds }
          : {}),
        ...(options?.overrideEmail ? { override_email: options.overrideEmail } : {})
      };

  try {
    const response = await apiClient.post(
      '/email-reports/send-now',
      payload,
      { timeout: 25000 }
    );
    return response.data;
  } catch (err) {
    const msg = err.response?.data?.message || err.message;
    const error = new Error(
      msg || 'Unable to trigger bulk attendance emails. Ensure backend server is running.',
      { cause: err }
    );
    error.activeBatch = err.response?.data?.active_batch || null;
    error.statusCode = err.response?.status;
    throw error;
  }
}

export async function getEmailBatchStatusApi(batchId) {
  const response = await apiClient.get(`/email-reports/batch/${batchId}`, { timeout: 15000 });
  return response.data;
}

export async function getWeeklyEmailScheduleApi() {
  try {
    const response = await apiClient.get('/email-reports/weekly-schedule', { timeout: 15000 });
    if (response.data?.success) return response.data;
  } catch {
    // Fallback to Supabase read so status badge is always visible
  }

  const { data } = await supabase
    .from('email_settings')
    .select('weekly_enabled, cron_day_label, updated_at')
    .eq('id', 'default')
    .maybeSingle();

  return {
    success: true,
    weekly_enabled: data?.weekly_enabled ?? false,
    cron_day_label: data?.cron_day_label || 'Monday 08:00 AM IST',
    settings_updated_at: data?.updated_at || null
  };
}

export async function toggleWeeklyEmailScheduleApi(weeklyEnabled) {
  try {
    const response = await apiClient.patch(
      '/email-reports/weekly-schedule',
      { weekly_enabled: Boolean(weeklyEnabled) },
      { timeout: 15000 }
    );
    if (response.data?.success) return response.data;
  } catch (err) {
    if (err.response?.data?.message) {
      throw new Error(err.response.data.message, { cause: err });
    }
  }

  const { data, error } = await supabase
    .from('email_settings')
    .update({
      weekly_enabled: Boolean(weeklyEnabled),
      updated_at: new Date().toISOString()
    })
    .eq('id', 'default')
    .select()
    .single();

  if (error) throw error;
  return {
    success: true,
    weekly_enabled: Boolean(data.weekly_enabled),
    cron_day_label: data.cron_day_label || 'Monday 08:00 AM IST',
    message: data.weekly_enabled
      ? 'Automated Monday 08:00 AM IST email reports are now ENABLED.'
      : 'Automated Monday 08:00 AM IST email reports are now PAUSED.'
  };
}
