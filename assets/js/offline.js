/* Çevrimdışı sayfası: bağlantı gelince kendiliğinden yeniden dener. */
const retry = () => location.replace('/');
document.getElementById('retry').addEventListener('click', retry);
window.addEventListener('online', retry);
