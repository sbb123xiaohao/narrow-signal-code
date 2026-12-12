// Use local time once, when a new window is opened. Most of the day uses the normal title.
export function launchGreetingKey(hour: number) {
  if (hour >= 23 || hour < 5) return 'greetingNight';
  if (hour >= 6 && hour < 8) return 'greetingEarly';
  if (hour === 12) return 'greetingLunch';
  if (hour >= 19 && hour < 21) return 'greetingDusk';
  return '';
}
