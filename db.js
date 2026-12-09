// =====================================================
// db.js  -  Supabase connection shared by every page
// =====================================================

// 1) PASTE YOUR OWN VALUES (Supabase > Project Settings > API)
//    Use the "anon / public" key ONLY. Never the service_role key.
const SUPABASE_URL = "https://dokesbxrkvglhotkpxxs.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_ZL39YDmBPkHxHKlCFONfFw_mXPpYYPD";

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Usernames become fake emails, because Supabase Auth logs in with email.
function usernameToEmail(username) {
    return username.trim().toLowerCase() + "@bookapp.app";
}

const DB = {

    userId: null,
    username: "",
    role: "",
    queue: Promise.resolve(),
    snapshot: { books: {}, bookmarks: [] },


    // ---------- start a protected page ----------
    // Checks login, downloads data, THEN runs the page's own script.
    async boot() {

        const { data } = await sb.auth.getSession();

        if (!data.session) {
            localStorage.removeItem("currentUser");
            location.replace("login.html");
            return;
        }

        this.userId = data.session.user.id;

        const { data: profile, error } = await sb
            .from("profiles")
            .select("username, role")
            .eq("id", this.userId)
            .single();

        if (error || !profile) {
            await sb.auth.signOut();
            location.replace("login.html");
            return;
        }

        this.username = profile.username;
        this.role = profile.role;

        // Only username + role (no password) is kept in the browser
        localStorage.setItem("currentUser", JSON.stringify(profile));

        await this.loadAll();

        // Run the page's original script now that data is ready
        const holder = document.getElementById("app-script");
        const s = document.createElement("script");
        s.textContent = holder.textContent;
        document.body.appendChild(s);
    },


    // ---------- download everything into the page's cache ----------
    async loadAll() {

        const [b, r, m] = await Promise.all([
            sb.from("books").select("*").order("created_at"),
            sb.from("ratings").select("book_id, username, rating"),
            sb.from("bookmarks").select("book_id").eq("user_id", this.userId)
        ]);

        if (b.error || r.error || m.error) {
            console.error(b.error || r.error || m.error);
            alert("Could not load data from the server.");
        }

        const ratingsByBook = {};
        (r.data || []).forEach(x => {
            (ratingsByBook[x.book_id] = ratingsByBook[x.book_id] || [])
                .push({ username: x.username, rating: x.rating });
        });

        const books = (b.data || []).map(row => ({
            id: row.id,
            title: row.title,
            author: row.author,
            genre: row.genre,
            synopsis: row.synopsis,
            status: row.status,
            cover: row.cover || "",
            writer: row.writer,
            chapters: row.chapters || [],
            ratings: ratingsByBook[row.id] || []
        }));

        const ids = (m.data || []).map(x => x.book_id);

        localStorage.setItem("books", JSON.stringify(books));
        localStorage.setItem("bookmarks",
            JSON.stringify({ [this.username]: ids }));

        this.rememberSnapshot(books, ids);
    },


    // ---------- remember what the server has, to detect changes ----------
    rememberSnapshot(books, bookmarkIds) {

        this.snapshot.books = {};

        books.forEach(b => {
            this.snapshot.books[String(b.id)] = {
                core: JSON.stringify(this.core(b)),
                myRating: this.myRating(b)
            };
        });

        this.snapshot.bookmarks = bookmarkIds.map(String);
    },

    core(b) {
        return {
            title: b.title || "",
            author: b.author || "",
            genre: b.genre || "",
            synopsis: b.synopsis || "",
            status: b.status || "Ongoing",
            cover: b.cover || "",
            chapters: b.chapters || []
        };
    },

    myRating(b) {
        const mine = (b.ratings || []).find(x => x.username === this.username);
        return mine ? Number(mine.rating) : null;
    },

    // run saves one after another so they never overlap
    enqueue(job) {
        this.queue = this.queue.then(job).catch(err => {
            console.error(err);
            alert("Could not save to the server. Check your connection and try again.");
        });
    },


    // ---------- replaces localStorage.setItem("books", ...) ----------
    saveBooks(books) {

        localStorage.setItem("books", JSON.stringify(books));

        const upserts = [];
        const ratingUpserts = [];
        const next = {};
        const seen = new Set();

        books.forEach(b => {

            const id = String(b.id);
            seen.add(id);

            const coreStr = JSON.stringify(this.core(b));
            const mine = this.myRating(b);
            const prev = this.snapshot.books[id];

            if (this.role === "writer" &&
                String(b.writer) === this.username &&
                (!prev || prev.core !== coreStr)) {

                upserts.push({
                    id: id,
                    writer_id: this.userId,
                    writer: this.username,
                    ...this.core(b)
                });
            }

            if (mine !== null && (!prev || prev.myRating !== mine)) {
                ratingUpserts.push({
                    book_id: id,
                    user_id: this.userId,
                    username: this.username,
                    rating: mine
                });
            }

            next[id] = {
                core: (this.role === "writer" && String(b.writer) === this.username)
                    ? coreStr : (prev ? prev.core : coreStr),
                myRating: mine
            };
        });

        const removed = Object.keys(this.snapshot.books)
            .filter(id => !seen.has(id));

        this.snapshot.books = next;

        this.enqueue(async () => {

            if (upserts.length) {
                const { error } = await sb.from("books").upsert(upserts);
                if (error) throw error;
            }

            if (ratingUpserts.length) {
                const { error } = await sb.from("ratings")
                    .upsert(ratingUpserts, { onConflict: "book_id,user_id" });
                if (error) throw error;
            }

            if (removed.length && this.role === "writer") {
                const { error } = await sb.from("books")
                    .delete().in("id", removed);
                if (error) throw error;
            }
        });
    },


    // ---------- replaces localStorage.setItem("bookmarks", ...) ----------
    saveBookmarks(store) {

        localStorage.setItem("bookmarks", JSON.stringify(store));

        const now = (store[this.username] || []).map(String);
        const before = this.snapshot.bookmarks;

        const add = now.filter(id => !before.includes(id));
        const del = before.filter(id => !now.includes(id));

        this.snapshot.bookmarks = now;

        this.enqueue(async () => {

            if (add.length) {
                const { error } = await sb.from("bookmarks").insert(
                    add.map(id => ({ user_id: this.userId, book_id: id }))
                );
                if (error) throw error;
            }

            if (del.length) {
                const { error } = await sb.from("bookmarks")
                    .delete().eq("user_id", this.userId).in("book_id", del);
                if (error) throw error;
            }
        });
    },


    // ---------- replaces logout ----------
    async signOut() {
        await sb.auth.signOut();
        localStorage.removeItem("currentUser");
        localStorage.removeItem("books");
        localStorage.removeItem("bookmarks");
        location.href = "login.html";
    }
};
