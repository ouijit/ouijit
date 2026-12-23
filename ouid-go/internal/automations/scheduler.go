package automations

import (
	"sort"
	"sync"
	"time"
)

const (
	// Checked at least this often, so a clock change or the machine waking is noticed.
	recheck    = time.Minute
	maxSkipped = 50
)

func scheduleKey(at int64) string {
	return "schedule:" + time.UnixMilli(at).UTC().Format("2006-01-02T15:04")
}

// dueTimes is every time one of its schedules came due in (after, until], oldest first.
func dueTimes(d *Definition, after, until int64) []int64 {
	times := map[int64]bool{}
	for _, t := range d.Triggers {
		if !t.isSchedule() {
			continue
		}
		at, ok := nextRunMs(t, time.UnixMilli(after))
		for ok && at <= until && len(times) < 1000 {
			times[at] = true
			at, ok = nextRunMs(t, time.UnixMilli(at))
		}
	}
	out := make([]int64, 0, len(times))
	for at := range times {
		out = append(out, at)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// tick delivers what came due since it last looked. What was missed while the
// machine slept or ouid was stopped is one run: the latest time runs, the ones
// before it are logged as skipped, and a tick while one already waits folds into it.
func tick(now time.Time) {
	ms := now.UnixMilli()
	for _, d := range listDefinitions() {
		if d.State != "active" || !hasSchedule(d) {
			continue
		}
		through := getState(d.ID).ScheduledThrough
		updateState(d.ID, func(s *stateRow) { s.ScheduledThrough = &ms })
		if through == nil {
			continue
		}
		due := dueTimes(d, *through, ms)
		if len(due) == 0 {
			continue
		}
		latest := due[len(due)-1]
		for _, missed := range due[max(0, len(due)-1-maxSkipped) : len(due)-1] {
			logSkipped(d.ID, delivery{Source: "schedule", Key: scheduleKey(missed), Words: "Schedule"}, missed)
		}
		waiting := false
		for _, p := range pendingDeliveries(d.ID) {
			if p.Source == "schedule" {
				waiting = true
			}
		}
		if !waiting {
			_, _ = deliver(d, delivery{Source: "schedule", Key: scheduleKey(latest), Words: "Schedule"}, now)
		}
	}
}

func hasSchedule(d *Definition) bool {
	for _, t := range d.Triggers {
		if t.isSchedule() {
			return true
		}
	}
	return false
}

func nextDue(now time.Time) time.Time {
	soonest := now.Add(recheck)
	for _, d := range listDefinitions() {
		if d.State != "active" {
			continue
		}
		for _, t := range d.Triggers {
			if !t.isSchedule() {
				continue
			}
			if at, err := nextRun(t, now); err == nil && at.Before(soonest) {
				soonest = at
			}
		}
	}
	return soonest
}

var scheduler struct {
	sync.Mutex
	timer   *time.Timer
	stopped bool
}

// resetScheduler sets the timer for the soonest time again, as after an automation changes.
func resetScheduler() {
	now := time.Now()
	wait := time.Until(nextDue(now)) + 50*time.Millisecond
	scheduler.Lock()
	defer scheduler.Unlock()
	if scheduler.stopped {
		return
	}
	if scheduler.timer != nil {
		scheduler.timer.Stop()
	}
	scheduler.timer = time.AfterFunc(max(wait, 0), func() {
		tick(time.Now())
		resetScheduler()
	})
}

func stopScheduler() {
	scheduler.Lock()
	defer scheduler.Unlock()
	scheduler.stopped = true
	if scheduler.timer != nil {
		scheduler.timer.Stop()
	}
}
