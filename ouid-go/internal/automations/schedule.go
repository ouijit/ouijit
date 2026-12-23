package automations

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	dayNames = []string{"sun", "mon", "tue", "wed", "thu", "fri", "sat"}
	dayWords = []string{"Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"}
	clockAt  = regexp.MustCompile(`^\d{1,2}:\d{2}$`)
	dayName  = regexp.MustCompile(`[a-z]{3}`)
)

type cronFields struct {
	minutes, hours, days, months, weekdays map[int]bool
	anyDay, anyWeekday                     bool
}

func parseCron(expression string) (*cronFields, error) {
	parts := strings.Fields(expression)
	if len(parts) != 5 {
		return nil, fmt.Errorf("A cron expression has five fields: %q", expression)
	}
	f := &cronFields{anyDay: parts[2] == "*", anyWeekday: parts[4] == "*"}
	var err error
	if f.minutes, err = cronField(parts[0], 0, 59); err != nil {
		return nil, err
	}
	if f.hours, err = cronField(parts[1], 0, 23); err != nil {
		return nil, err
	}
	if f.days, err = cronField(parts[2], 1, 31); err != nil {
		return nil, err
	}
	if f.months, err = cronField(parts[3], 1, 12); err != nil {
		return nil, err
	}
	weekday := dayName.ReplaceAllStringFunc(strings.ToLower(parts[4]), func(n string) string {
		for i, d := range dayNames {
			if d == n {
				return strconv.Itoa(i)
			}
		}
		return "-1"
	})
	weekdays, err := cronField(weekday, 0, 7)
	if err != nil {
		return nil, err
	}
	f.weekdays = map[int]bool{}
	for d := range weekdays {
		f.weekdays[d%7] = true
	}
	return f, nil
}

func cronField(text string, min, max int) (map[int]bool, error) {
	bad := fmt.Errorf("Not a cron field: %q", text)
	values := map[int]bool{}
	for _, part := range strings.Split(text, ",") {
		rangeText, stepText, stepped := strings.Cut(part, "/")
		step := 1
		if stepped {
			n, err := strconv.Atoi(stepText)
			if err != nil {
				return nil, bad
			}
			step = n
		}
		var from, to int
		if rangeText == "*" {
			from, to = min, max
		} else {
			fromText, endText, ranged := strings.Cut(rangeText, "-")
			var err error
			if from, err = strconv.Atoi(fromText); err != nil {
				return nil, bad
			}
			switch {
			case ranged:
				if to, err = strconv.Atoi(endText); err != nil {
					return nil, bad
				}
			case stepped:
				to = max
			default:
				to = from
			}
		}
		if from < min || to > max || from > to || step < 1 {
			return nil, bad
		}
		for v := from; v <= to; v += step {
			values[v] = true
		}
	}
	return values, nil
}

func (f *cronFields) matches(t time.Time) bool {
	if !f.minutes[t.Minute()] || !f.hours[t.Hour()] || !f.months[int(t.Month())] {
		return false
	}
	day, weekday := f.days[t.Day()], f.weekdays[int(t.Weekday())]
	// cron's rule: with both restricted, either one matching is enough.
	if !f.anyDay && !f.anyWeekday {
		return day || weekday
	}
	return day && weekday
}

func onDay(t Trigger, weekday int) bool {
	word, list := t.days()
	switch word {
	case "daily":
		return true
	case "weekdays":
		return weekday >= 1 && weekday <= 5
	}
	for _, d := range list {
		if d == weekday {
			return true
		}
	}
	return false
}

// nextRun is the first time after `after` the schedule runs, in this machine's
// time. An interval keeps to the clock from midnight: every 5 minutes runs at
// :00, :05 and on.
func nextRun(t Trigger, after time.Time) (time.Time, error) {
	after = after.Local()
	switch {
	case t.Every != nil:
		midnight := time.Date(after.Year(), after.Month(), after.Day(), 0, 0, 0, 0, time.Local)
		step := time.Duration(*t.Every) * time.Minute
		next := midnight.Add((after.Sub(midnight)/step + 1) * step)
		tomorrow := midnight.AddDate(0, 0, 1)
		if next.Before(tomorrow) {
			return next, nil
		}
		return tomorrow, nil
	case t.At != nil:
		h, m := 0, 0
		fmt.Sscanf(*t.At, "%d:%d", &h, &m)
		for i := 0; i < 8; i++ {
			d := after.AddDate(0, 0, i)
			day := time.Date(d.Year(), d.Month(), d.Day(), h, m, 0, 0, time.Local)
			if day.After(after) && onDay(t, int(day.Weekday())) {
				return day, nil
			}
		}
		return time.Time{}, errors.New("A schedule with no days never runs")
	case t.Cron != nil:
		f, err := parseCron(*t.Cron)
		if err != nil {
			return time.Time{}, err
		}
		candidate := after.Truncate(time.Minute)
		for i := 0; i < 366*24*60; i++ {
			candidate = candidate.Add(time.Minute)
			if f.matches(candidate) {
				return candidate, nil
			}
		}
		return time.Time{}, fmt.Errorf("%q never runs", *t.Cron)
	}
	return time.Time{}, errors.New("A schedule needs every, at or cron")
}

func nextRunMs(t Trigger, after time.Time) (int64, bool) {
	next, err := nextRun(t, after)
	if err != nil {
		return 0, false
	}
	return next.UnixMilli(), true
}

func scheduleWords(t Trigger) string {
	switch {
	case t.Every != nil:
		every := int(*t.Every)
		switch {
		case every%1440 == 0:
			if every == 1440 {
				return "day"
			}
			return fmt.Sprintf("%d days", every/1440)
		case every%60 == 0:
			if every == 60 {
				return "hour"
			}
			return fmt.Sprintf("%d hours", every/60)
		case every == 1:
			return "minute"
		}
		return fmt.Sprintf("%d minutes", every)
	case t.At != nil:
		word, list := t.days()
		which := "day"
		switch word {
		case "weekdays":
			which = "weekday"
		case "daily":
		default:
			names := make([]string, 0, len(list))
			for _, d := range list {
				if d >= 0 && d < 7 {
					names = append(names, dayWords[d])
				}
			}
			which = strings.Join(names, ", ")
		}
		return which + " at " + *t.At
	case t.Cron != nil:
		return "time cron matches " + *t.Cron
	}
	return ""
}

var columnWords = map[string]string{"todo": "To do", "in_progress": "In progress", "in_review": "In review", "done": "Done"}

var changeWords = map[string]string{
	"review-requested": "asks for your review",
	"reviewed":         "gets a review",
	"commented":        "gets a comment",
	"checks":           "finishes its checks",
	"merged":           "is merged",
}

func triggerWords(t Trigger, projectName func(string) string) string {
	switch t.Kind {
	case "schedule":
		return "Every " + scheduleWords(t)
	case "event":
		where := "any project"
		if t.Project != "" {
			where = projectName(t.Project)
		}
		switch t.On {
		case "task-moved":
			to := ""
			if t.To != "" {
				to = " to " + columnWords[t.To]
			}
			return "A task in " + where + " moves" + to
		case "turn-ended":
			return "A chat in " + where + " finishes a turn"
		case "asked":
			return "A chat in " + where + " asks"
		case "hook-failed":
			hook := ""
			if t.Hook != "" {
				hook = " " + t.Hook
			}
			return "A" + hook + " hook fails in " + where
		case "pr-changed":
			who := "A pull request"
			if t.Mine {
				who = "One of your pull requests"
			}
			what := "changes"
			if t.Change != "" {
				what = changeWords[t.Change]
			}
			return who + " in " + where + " " + what
		}
		return ""
	}
	return "When it’s called"
}
