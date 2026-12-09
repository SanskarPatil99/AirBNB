const express = require("express");
const router = express.Router();
const Listing = require("../models/listings.js");
const Booking = require("../models/booking.js");
const Notification = require("../models/notification.js");
const { isLoggedIn, isHost, isGuest } = require("../middleware.js");

function wrapAsync(fn) {
    return function (req, res, next) {
        fn(req, res, next).catch(next);
    };
}

function money(n) {
    return "₹" + Number(n).toLocaleString("en-IN");
}

// ---------- Guest: request a booking ----------
router.post("/listings/:id/book", isLoggedIn, isGuest, wrapAsync(async (req, res) => {
    const { id } = req.params;
    const { checkIn, checkOut, guests } = req.body;

    const listing = await Listing.findById(id);
    if (!listing) {
        req.flash("error", "Listing you requested does not exist!");
        return res.redirect("/listings");
    }
    if (!listing.owner) {
        req.flash("error", "This listing has no host yet, so it can't be booked.");
        return res.redirect(`/listings/${id}`);
    }

    const inDate = new Date(checkIn);
    const outDate = new Date(checkOut);
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    if (isNaN(inDate) || isNaN(outDate)) {
        req.flash("error", "Please choose valid check-in and check-out dates.");
        return res.redirect(`/listings/${id}`);
    }
    if (inDate < today) {
        req.flash("error", "Check-in can't be in the past.");
        return res.redirect(`/listings/${id}`);
    }
    if (outDate <= inDate) {
        req.flash("error", "Check-out must be after check-in.");
        return res.redirect(`/listings/${id}`);
    }

    const clash = await Booking.findOne({
        listing: id,
        status: "confirmed",
        checkIn: { $lt: outDate },
        checkOut: { $gt: inDate },
    });
    if (clash) {
        req.flash("error", "Sorry, those dates are already booked. Try other dates.");
        return res.redirect(`/listings/${id}`);
    }

    const nights = Math.round((outDate - inDate) / (1000 * 60 * 60 * 24));
    const totalPrice = nights * Number(listing.price);
    const guestCount = Math.max(1, parseInt(guests, 10) || 1);

    await Booking.create({
        listing: listing._id,
        guest: req.user._id,
        host: listing.owner,
        checkIn: inDate,
        checkOut: outDate,
        guests: guestCount,
        nights,
        totalPrice,
    });

    await Notification.create({
        user: listing.owner,
        message: `${req.user.username} requested to book "${listing.title}" for ${nights} night(s) (${money(totalPrice)}).`,
        link: "/host/dashboard",
    });

    req.flash("success", "Booking request sent! The host will confirm soon.");
    res.redirect("/my-bookings");
}));

// ---------- Guest: my bookings ----------
router.get("/my-bookings", isLoggedIn, isGuest, wrapAsync(async (req, res) => {
    const bookings = await Booking.find({ guest: req.user._id })
        .populate("listing")
        .sort({ createdAt: -1 });
    res.render("bookings/my-bookings.ejs", { bookings });
}));

// ---------- Guest: cancel ----------
router.post("/bookings/:id/cancel", isLoggedIn, isGuest, wrapAsync(async (req, res) => {
    const booking = await Booking.findById(req.params.id).populate("listing");
    if (!booking || !booking.guest.equals(req.user._id)) {
        req.flash("error", "Booking not found.");
        return res.redirect("/my-bookings");
    }
    if (!["pending", "confirmed"].includes(booking.status)) {
        req.flash("error", "This booking can't be cancelled.");
        return res.redirect("/my-bookings");
    }

    booking.status = "cancelled";
    await booking.save();

    await Notification.create({
        user: booking.host,
        message: `${req.user.username} cancelled their booking for "${booking.listing ? booking.listing.title : "your listing"}".`,
        link: "/host/dashboard",
    });

    req.flash("success", "Booking cancelled.");
    res.redirect("/my-bookings");
}));

// ---------- Host: dashboard ----------
router.get("/host/dashboard", isLoggedIn, isHost, wrapAsync(async (req, res) => {
    const listings = await Listing.find({ owner: req.user._id });
    const bookings = await Booking.find({ host: req.user._id })
        .populate("listing")
        .populate("guest")
        .sort({ createdAt: -1 });
    res.render("bookings/host-dashboard.ejs", { listings, bookings });
}));

// ---------- Host: accept / decline ----------
router.post("/bookings/:id/status", isLoggedIn, isHost, wrapAsync(async (req, res) => {
    const { status } = req.body;
    if (!["confirmed", "declined"].includes(status)) {
        req.flash("error", "Invalid action.");
        return res.redirect("/host/dashboard");
    }

    const booking = await Booking.findById(req.params.id).populate("listing");
    if (!booking || !booking.host.equals(req.user._id)) {
        req.flash("error", "Booking not found.");
        return res.redirect("/host/dashboard");
    }
    if (booking.status !== "pending") {
        req.flash("error", "This request was already handled.");
        return res.redirect("/host/dashboard");
    }

    if (status === "confirmed") {
        const clash = await Booking.findOne({
            _id: { $ne: booking._id },
            listing: booking.listing._id,
            status: "confirmed",
            checkIn: { $lt: booking.checkOut },
            checkOut: { $gt: booking.checkIn },
        });
        if (clash) {
            req.flash("error", "Those dates clash with another confirmed booking.");
            return res.redirect("/host/dashboard");
        }
    }

    booking.status = status;
    await booking.save();

    const title = booking.listing ? booking.listing.title : "your stay";
    await Notification.create({
        user: booking.guest,
        message:
            status === "confirmed"
                ? `Good news! Your booking for "${title}" was confirmed.`
                : `Sorry, your booking request for "${title}" was declined.`,
        link: "/my-bookings",
    });

    req.flash("success", status === "confirmed" ? "Booking confirmed." : "Booking declined.");
    res.redirect("/host/dashboard");
}));

// ---------- Notifications (both roles) ----------
router.get("/notifications", isLoggedIn, wrapAsync(async (req, res) => {
    const notifications = await Notification.find({ user: req.user._id })
        .sort({ createdAt: -1 })
        .limit(50);
    await Notification.updateMany({ user: req.user._id, read: false }, { read: true });
    res.locals.unreadCount = 0;
    res.render("notifications/index.ejs", { notifications });
}));

module.exports = router;