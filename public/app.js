
async function loadVideos() {
  const box = document.getElementById("videos");
  const message = document.getElementById("message");

  try {
    const response = await fetch("/api/videos");
    if (!response.ok) throw new Error("Videos unavailable");

    const videos = await response.json();
    box.innerHTML = "";

    if (!videos.length) {
      message.textContent = "अभी कोई वीडियो नहीं है।";
      return;
    }

    message.textContent = "";

    videos.forEach(video => {
      const card = document.createElement("div");
      card.className = "card";

      const thumb = document.createElement("div");
      thumb.className = "thumb";
      thumb.textContent = "▶";

      const title = document.createElement("h3");
      title.textContent = video.title || "Anurag TV Video";

      const info = document.createElement("p");
      info.textContent = (video.creator || "Creator") +
        " · " + (video.views || 0) + " views";

      card.append(thumb, title, info);
      card.onclick = () => {
        if (!video.url) return;
        const player = document.createElement("video");
        player.src = video.url;
        player.controls = true;
        player.autoplay = true;
        player.style.width = "100%";
        box.replaceChildren(player);
      };

      box.appendChild(card);
    });
  } catch (error) {
    message.textContent = "वीडियो लोड नहीं हो पाए।";
  }
}

function searchVideos() {
  const query = document.getElementById("search").value.trim();
  fetch("/api/videos")
    .then(response => response.json())
    .then(videos => {
      const filtered = videos.filter(video =>
        (video.title || "").toLowerCase().includes(query.toLowerCase())
      );
      const box = document.getElementById("videos");
      box.innerHTML = "";
      filtered.forEach(video => {
        const card = document.createElement("div");
        card.className = "card";
        card.textContent = video.title;
        box.appendChild(card);
      });
    })
    .catch(() => {
      document.getElementById("message").textContent = "Search नहीं हो पाया।";
    });
}

function showShorts() {
  document.getElementById("shorts")
    .scrollIntoView({ behavior: "smooth" });
}

function showProfile() {
  alert("Profile सुविधा अगले अपडेट में जोड़ी जाएगी।");
}

function uploadVideo() {
  alert("Upload सुविधा के लिए Login और सुरक्षित Storage जोड़ना बाकी है।");
}

loadVideos();
