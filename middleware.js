const Listing = require("./models/listings.js");

module.exports.isLoggedIn = (req, res, next) => {
    if (!req.isAuthenticated()) {
        if (req.method === "GET") {
            req.session.redirectUrl = req.originalUrl;
        }
        req.flash("error", "You must be logged in first!");
        return res.redirect("/login");
    }
    next();
};

module.exports.saveRedirectUrl = (req, res, next) => {
    if (req.session.redirectUrl) {
        res.locals.redirectUrl = req.session.redirectUrl;
    }
    next();
};

// Use AFTER isLoggedIn
module.exports.isHost = (req, res, next) => {
    if (req.user.role !== "host") {
        req.flash("error", "Only hosts can do that. Sign up with a Host account.");
        return res.redirect("/listings");
    }
    next();
};

// Use AFTER isLoggedIn
module.exports.isGuest = (req, res, next) => {
    if (req.user.role === "host") {
        req.flash("error", "Hosts can't book stays or write reviews. Use a Guest account.");
        return res.redirect("/host/dashboard");
    }
    next();
};

// Use AFTER isLoggedIn. Route must have :id = listing id
module.exports.isOwner = async (req, res, next) => {
    try {
        const listing = await Listing.findById(req.params.id);
        if (!listing) {
            req.flash("error", "Listing you requested does not exist!");
            return res.redirect("/listings");
        }
        if (!listing.owner || !listing.owner.equals(req.user._id)) {
            req.flash("error", "You don't have permission to do that.");
            return res.redirect(`/listings/${req.params.id}`);
        }
        next();
    } catch (err) {
        next(err);
    }
};