/* "No filter": plain camera feed rendered through the same pipeline,
 * so the preview and the monitor output never change source. */
PoppFilters.register('none', {
  label: 'None',
  create: function () {
    return {};
  }
});
