/* Çevrimdışı sayfası: bağlantı gelince otomatik yeniden dener. */
(function () {
  var go = function () { location.replace('/'); };
  document.getElementById('retry').addEventListener('click', go);
  window.addEventListener('online', go);
})();
