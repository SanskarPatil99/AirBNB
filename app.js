// Load .env only when running locally (Render provides its own env vars)
if (process.env.NODE_ENV !== "production") {
    require("dotenv").config();
}

const express = require("express");
const app = express();
const mongoose = require("mongoose");
const Listing = require("./models/listings.js");
const Review = require("./models/review.js");
const Booking = require("./models/booking.js");
const Notification = require("./models/notification.js");
const path = require("path");
const methodOverride = require("method-override");
const ejsMate = require("ejs-mate");
const session = require("express-session");
const { MongoStore } = require("connect-mongo");
const flash = require("connect-flash");
const { listingSchema } = require("./schema.js");
const passport = require("passport");
const LocalStrategy = require("passport-local");
const User = require("./models/User.js");
const userRouter = require("./routes/user.js");
const bookingRouter = require("./routes/booking.js");
const { isLoggedIn, isHost, isGuest, isOwner } = require("./middleware.js");

const isProduction = process.env.NODE_ENV === "production";

// Atlas URL in production / when set in .env, local DB as a fallback
const dbUrl = process.env.ATLASDB_URL || "mongodb://127.0.0.1:27017/wanderlust";

// Needed so secure cookies work behind Render's proxy
if (isProduction) {
    app.set("trust proxy", 1);
}

// ===============================
// MongoDB Connection
// ===============================
main()
    .then(() => console.log("Connected to DB"))
    .catch((err) => console.log(err));

async function main() {
    await mongoose.connect(dbUrl);
}

// ===============================
// Helpers
// ===============================
class ExpressError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function wrapAsync(fn) {
    return function (req, res, next) {
        fn(req, res, next).catch(next);
    };
}

function validateListing(req, res, next) {
    const { error } = listingSchema.validate(req.body);
    if (error) {
        const msg = error.details.map((el) => el.message).join(", ");
        throw new ExpressError(400, msg);
    }
    next();
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function buildAlerts(messages, type) {
    return messages
        .map(
            (msg) => `
<div class="alert alert-${type} alert-dismissible fade show" role="alert">
    ${escapeHtml(msg)}
    <button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Close"></button>
</div>`
        )
        .join("");
}

// ===============================
// EJS Setup
// ===============================
app.engine("ejs", ejsMate);
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.static(path.join(__dirname, "/public")));

// ===============================
// Middleware (order matters: session -> flash -> passport -> locals -> routes)
// ===============================
app.use(express.urlencoded({ extended: true }));
app.use(methodOverride("_method"));

// Sessions are stored in MongoDB so logins survive restarts on Render
const sessionSecret = process.env.SECRET || "mysupersecretcode";

const store = MongoStore.create({
    mongoUrl: dbUrl,
    crypto: {
        secret: sessionSecret,
    },
    touchAfter: 24 * 3600, // seconds
});

store.on("error", (err) => {
    console.log("ERROR in MONGO SESSION STORE", err);
});

const sessionOptions = {
    store,
    secret: sessionSecret,
    resave: false,
    saveUninitialized: true,
    cookie: {
        expires: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        maxAge: 7 * 24 * 60 * 60 * 1000,
        httpOnly: true,
        secure: isProduction, // HTTPS only on the live site
    },
};

app.use(session(sessionOptions));
app.use(flash());

app.use(passport.initialize());
app.use(passport.session());
passport.use(new LocalStrategy(User.authenticate()));

passport.serializeUser(User.serializeUser());
passport.deserializeUser(User.deserializeUser());

// Available in every EJS file
app.use((req, res, next) => {
    res.locals.flashHtml =
        buildAlerts(req.flash("success"), "success") +
        buildAlerts(req.flash("error"), "danger");
    res.locals.currUser = req.user;
    res.locals.fmtDate = (d) =>
        new Date(d).toLocaleDateString("en-IN", {
            day: "numeric",
            month: "short",
            year: "numeric",
            timeZone: "UTC",
        });
    res.locals.money = (n) => "₹" + Number(n).toLocaleString("en-IN");
    next();
});

// Unread notification count for the navbar bell
app.use(wrapAsync(async (req, res, next) => {
    res.locals.unreadCount = req.user
        ? await Notification.countDocuments({ user: req.user._id, read: false })
        : 0;
    next();
}));

// ===============================
// Routes
// ===============================
app.get("/", (req, res) => {
    res.redirect("/listings");
});

// Auth + profile
app.use("/", userRouter);

// Bookings, host dashboard, notifications
app.use("/", bookingRouter);

// ---------- Listings ----------
app.get("/listings", wrapAsync(async (req, res) => {
    const { q } = req.query;
    let filter = {};
    if (q && q.trim()) {
        const rx = new RegExp(q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        filter = { $or: [{ title: rx }, { location: rx }, { country: rx }] };
    }
    const allListings = await Listing.find(filter);
    res.render("listings/index.ejs", { allListings, q: q || "" });
}));

// Only hosts can add listings
app.get("/listings/new", isLoggedIn, isHost, (req, res) => {
    res.render("listings/new.ejs");
});

app.post("/listings", isLoggedIn, isHost, validateListing, wrapAsync(async (req, res) => {
    const listing = new Listing(req.body.listing);
    listing.owner = req.user._id;
    await listing.save();
    req.flash("success", "New listing created!");
    res.redirect("/host/dashboard");
}));

app.get("/listings/:id", wrapAsync(async (req, res) => {
    const listing = await Listing.findById(req.params.id)
        .populate("reviews")
        .populate("owner");
    if (!listing) {
        req.flash("error", "Listing you requested does not exist!");
        return res.redirect("/listings");
    }
    res.render("listings/show.ejs", { listing });
}));

// Only the listing's owner can edit or delete
app.get("/listings/:id/edit", isLoggedIn, isOwner, wrapAsync(async (req, res) => {
    const listing = await Listing.findById(req.params.id);
    res.render("listings/edit.ejs", { listing });
}));

app.put("/listings/:id", isLoggedIn, isOwner, validateListing, wrapAsync(async (req, res) => {
    const { id } = req.params;
    await Listing.findByIdAndUpdate(id, req.body.listing, {
        new: true,
        runValidators: true,
    });
    req.flash("success", "Listing updated!");
    res.redirect(`/listings/${id}`);
}));

app.delete("/listings/:id", isLoggedIn, isOwner, wrapAsync(async (req, res) => {
    const { id } = req.params;
    await Listing.findByIdAndDelete(id);
    await Booking.deleteMany({ listing: id });
    req.flash("success", "Listing deleted!");
    res.redirect("/host/dashboard");
}));

// ---------- Reviews (guests write, the listing's host can remove) ----------
app.post("/listings/:id/reviews", isLoggedIn, isGuest, wrapAsync(async (req, res) => {
    const listing = await Listing.findById(req.params.id);
    if (!listing) {
        req.flash("error", "Listing you requested does not exist!");
        return res.redirect("/listings");
    }

    const newReview = new Review(req.body.review);
    listing.reviews.push(newReview);

    await newReview.save();
    await listing.save();

    req.flash("success", "New review added!");
    res.redirect(`/listings/${listing._id}`);
}));

app.delete("/listings/:id/reviews/:reviewId", isLoggedIn, isOwner, wrapAsync(async (req, res) => {
    const { id, reviewId } = req.params;

    await Listing.findByIdAndUpdate(id, { $pull: { reviews: reviewId } });
    await Review.findByIdAndDelete(reviewId);

    req.flash("success", "Review deleted!");
    res.redirect(`/listings/${id}`);
}));

// ===============================
// 404 for unknown routes
// ===============================
app.use((req, res, next) => {
    next(new ExpressError(404, "Page not found."));
});

// ===============================
// ERROR HANDLER
// ===============================
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);

    let status = err.status || 500;
    let message = err.message || "Something went wrong.";

    if (err.name === "ValidationError") {
        status = 400;
        message = Object.values(err.errors).map((e) => e.message).join(", ");
    }

    if (err.name === "CastError") {
        status = 400;
        message = `Invalid value for "${err.path}".`;
    }

    res.status(status).render("error.ejs", { status, message });
});

// Render sets PORT automatically; 8080 is used locally
const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
    console.log(`Server is Listening to ${PORT}`);
});