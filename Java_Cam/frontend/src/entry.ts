const entry = new URL(window.location.href)
if (entry.searchParams.has('job') || entry.searchParams.has('surveyId')) {
  // Existing job and survey bookmarks also use the site root.
  entry.pathname = '/reader.html'
  window.location.replace(entry.href)
} else if (entry.searchParams.get('view') === 'tree' || entry.searchParams.has('topic') && !entry.searchParams.has('topicId')) {
  void import('./atlas/main')
} else {
  void import('./explore/main')
}
