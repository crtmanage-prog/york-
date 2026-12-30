window.yorkPayMinutes = lesson => Number(lesson.duration_minutes || (lesson.is_trial ? 30 : 60));

window.yorkLessonEnded = function (lesson, now = Date.now()) {
  return Date.parse(lesson.lesson_date) + window.yorkPayMinutes(lesson) * 60000 <= now;
};

window.yorkLessonPayable = function (lesson, now = Date.now()) {
  return (lesson.status === 'completed' ||
    (lesson.status === 'cancelled' && lesson.pay_despite_cancel === true))
    && window.yorkLessonEnded(lesson, now);
};

// Schedule rows belong to students. Pay once per teacher, group and start time.
// Call after excluding cancellations and transfers that don't qualify for pay.
window.yorkPaySessions = function yorkPaySessions(rows) {
  const seen = new Set();
  return rows.filter(lesson => {
    if (lesson.is_trial || !lesson.group_id) return true;
    const key = JSON.stringify([lesson.teacher_id, lesson.group_id, Date.parse(lesson.lesson_date)]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
