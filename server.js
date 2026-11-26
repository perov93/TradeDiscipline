require('dotenv').config();
const express = require('express'),
    dns = require('dns'),
    mongoose = require('mongoose'),
    session = require('express-session'),
    MongoStore = require('connect-mongo'),
    bcrypt = require('bcryptjs'),
    helmet = require('helmet'),
    rateLimit = require('express-rate-limit'),
    crypto = require('crypto'),
    fs = require('fs'),
    path = require('path');
const {
    User,
    Rule,
    Trade,
    SetupExample,
    State,
    Event,
    NoSetup
} = require('./models');
const {
    preferencesFor,
    TIMEZONES,
    CURRENCIES,
    applyPendingSettings
} = require('./lib/settings');
const {
    SESSION_CHOICES,
    resolveTradingSession
} = require('./lib/market-sessions');
const {
    isChecklistComplete,
    planFollowUpError
} = require('./lib/checklist');
const {
    tradingViewSnapshotId
} = require('./lib/tradingview');
const {
    recordReturnTo
} = require('./lib/navigation');
const {snapshotPreset,realizedR,presetMetrics,STOP_MANAGEMENT,STOP_MANAGEMENT_LABELS} = require('./lib/atm');
const {JOURNAL_NOTES_TEMPLATE} = require('./lib/journal-template');
const {resolveAccountSelection,tradeAccountLabel} = require('./lib/account-selection');
const {accountTrackingFor,validDate} = require('./lib/account-tracking');
const {accountLifecycleFor} = require('./lib/account-lifecycle');
const {
    createMediaUpload,
    videoType
} = require('./lib/media-upload');
const app = express();
app.set('view engine', 'ejs');
app.set('trust proxy', process.env.NODE_ENV === 'production' ? 1 : false);
const mediaDirectory = path.join(__dirname, 'uploads');
const maxTradeImages = 10;
const maxTradeVideos = 3;
const maxImageBytes = 5 * 1024 * 1024;
const maxVideoBytes = 1_000_000_000;
Object.assign(app.locals, {
    preferencesFor,
    settingsTimezones: TIMEZONES,
    settingsCurrencies: CURRENCIES,
    sessionChoices: SESSION_CHOICES,
    maxTradeImages,
    maxTradeVideos,
    maxImageBytes,
    maxVideoBytes,
    presetMetrics,
    stopManagementOptions: STOP_MANAGEMENT,
    stopManagementLabels: STOP_MANAGEMENT_LABELS,
    journalNotesTemplate: JOURNAL_NOTES_TEMPLATE
});
app.locals.tradeAccountLabel=tradeAccountLabel;
app.locals.accountTrackingFor=accountTrackingFor;
app.locals.accountLifecycleFor=accountLifecycleFor;
const {
    receive: receiveTradeMedia,
    requestImages,
    requestVideos,
    discardRequestUploads,
    removeStoredMedia
} = createMediaUpload({
    directory: mediaDirectory,
    maxImages: maxTradeImages,
    maxVideos: maxTradeVideos,
    maxImageBytes,
    maxVideoBytes
});
const receiveTradeImages=receiveTradeMedia;
const discardRequestImages=discardRequestUploads;
const removeStoredImage=removeStoredMedia;
const imageDirectory=mediaDirectory;
function storedTradeImages(trade) {
    if (!trade) return [];
    if (trade.images && trade.images.length) return trade.images.map(image => ({id: image.id, mime: image.mime}));
    return trade.imageId ? [{id: trade.imageId, mime: trade.imageMime}] : []
}
function storedTradeVideos(trade) {
    return trade && trade.videos ? trade.videos.map(video => ({id: video.id, mime: video.mime})) : [];
}

function imageType(file) {
    const bytes = fs.readFileSync(file.path);
    if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
    if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    return ''
}
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "https://widgets.tradingview-widget.com"],
            styleSrc: ["'self'"],
            styleSrcAttr: ["'unsafe-inline'"],
            imgSrc: ["'self'", "data:", "blob:", "https://*.tradingview.com", "https://*.tradingview-widget.com"],
            mediaSrc: ["'self'", "blob:"],
            connectSrc: ["'self'", "https://*.tradingview.com", "https://*.tradingview-widget.com"],
            frameSrc: ["https://*.tradingview.com", "https://*.tradingview-widget.com"]
        }
    }
}));
app.use(express.static('public'));
app.use(express.urlencoded({
    extended: true,
    limit: '25kb'
}));
app.use(express.json({
    limit: '25kb'
}));
const uri = process.env.MONGO_URI;
if (!uri || !process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
    console.error('Configure MONGO_URI and SESSION_SECRET (32+ characters) in .env');
    process.exit(1)
}
if (process.env.MONGO_DNS_SERVERS) {
    try {
        dns.setServers(process.env.MONGO_DNS_SERVERS.split(',').map(server => server.trim()));
    } catch (e) {
        console.error('Invalid MONGO_DNS_SERVERS:', e.message);
        process.exit(1)
    }
}
app.use(session({
    name: 'discipline.sid',
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: MongoStore.create({
        mongoUrl: uri,
        collectionName: 'sessions'
    }),
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 1000 * 60 * 60 * 24 * 14
    }
}));
app.use((req, res, next) => {
    if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
    res.locals.csrf = req.session.csrf;
    res.locals.me = req.session.user || null;
    res.locals.error = req.session.error || null;
    delete req.session.error;
    next()
});
app.use((req, res, next) => {
    res.locals.success = req.session.success || null;
    delete req.session.success;
    next()
});
app.use((req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        const token = req.body ?._csrf || req.headers['x-csrf-token'];
        if (typeof token !== 'string' || token.length !== req.session.csrf.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(req.session.csrf))) return res.status(403).send('Invalid form token. Refresh and try again.')
    }
    next()
});
const auth = (req, res, next) => req.session.user ? next() : res.redirect('/login');
const fail = (req, msg, to = '/') => {
    req.session.error = msg;
    return req.res.redirect(to)
};
const validId = id => mongoose.isValidObjectId(id);

function dayKey(date = new Date(), tz = 'Europe/Sofia') {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(date)
}
function timeKey(date = new Date(), tz = 'Europe/Sofia') {
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
    }).format(date)
}
const validTradeTime = value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const parseAccountCount = value => {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const count = Number(value);
    return Number.isInteger(count) && count >= 1 && count <= 100 ? count : null
};

function startOfNextDay(date, tz) {
    const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).formatToParts(date),
        values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)])),
        target = Date.UTC(values.year, values.month - 1, values.day + 1);
    let result = target;
    for (let i = 0; i < 3; i++) {
        const localParts = new Intl.DateTimeFormat('en-CA', {
                timeZone: tz,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hourCycle: 'h23'
            }).formatToParts(new Date(result)),
            local = Object.fromEntries(localParts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)])),
            represented = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
        result += target - represented
    }
    return new Date(result)
}

function zonedTime(dateKeyValue, hour, minute, tz) {
    const [year, month, day] = dateKeyValue.split('-').map(Number), target = Date.UTC(year, month - 1, day, hour, minute);
    let result = target;
    for (let i = 0; i < 3; i++) {
        const parts = new Intl.DateTimeFormat('en-CA', {
                timeZone: tz,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hourCycle: 'h23'
            }).formatToParts(new Date(result)),
            local = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)])),
            represented = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
        result += target - represented
    }
    return new Date(result)
}

function parseTradeDate(value,tradeTime,tz,now=new Date()) {
    if(typeof value!=='string'||!validDate(value)||value<'0100-01-01'||value>dayKey(now,tz)){
        return {error:'Enter a valid trade date, no later than today.'};
    }
    const [hour,minute]=tradeTime.split(':').map(Number);
    const date=zonedTime(value,hour,minute,tz);
    if(dayKey(date,tz)!==value||timeKey(date,tz)!==tradeTime){
        return {error:'That trade date and time do not exist in your timezone. Choose another time.'};
    }
    if(date>now)return {error:'Trade date and time cannot be in the future.'};
    return {value:date};
}

function nextFuturesTradingTime(date) {
    const key = dayKey(date, 'America/New_York'),
        [year, month, day] = key.split('-').map(Number),
        weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const closed = weekday === 6 ||
        (weekday === 5 && date >= zonedTime(key, 17, 0, 'America/New_York')) ||
        (weekday === 0 && date < zonedTime(key, 18, 0, 'America/New_York'));
    if (!closed) return date;
    const sunday = new Date(Date.UTC(year, month - 1, day + (7 - weekday) % 7));
    return zonedTime(dayKey(sunday, 'UTC'), 18, 0, 'America/New_York')
}

function nySessionSchedule(now) {
    const today = dayKey(now, 'America/New_York'),
        [year, month, day] = today.split('-').map(Number),
        events = [];
    for (let offset = -2; offset <= 20; offset++) {
        const date = new Date(Date.UTC(year, month - 1, day + offset)),
            weekday = date.getUTCDay();
        if (weekday === 0 || weekday === 6) continue;
        const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth()+1).padStart(2,'0')}-${String(date.getUTCDate()).padStart(2,'0')}`;
        events.push({
            at: zonedTime(key, 8, 30, 'America/New_York').toISOString(),
            type: 'premarket'
        }, {
            at: zonedTime(key, 9, 30, 'America/New_York').toISOString(),
            type: 'open'
        }, {
            at: zonedTime(key, 16, 0, 'America/New_York').toISOString(),
            type: 'close'
        })
    }
    const index = events.findIndex(event => Date.parse(event.at) > now.getTime()),
        next = events[index];
    let phase = 'WAITING FOR PRE-MARKET';
    if (next ?.type === 'open') phase = 'PRE-MARKET IS OPEN · NY OPEN AT 9:30 AM ET';
    else if (next ?.type === 'close') phase = 'REGULAR NY SESSION · CLOSES AT 4:00 PM ET';
    const milestone = 'COUNTDOWN TO 8:30 AM NEW YORK TIME',
        schedule = events.slice(Math.max(index - 2, 0));
    return {
        phase,
        milestone,
        nextAt: next ?.at || '',
        schedule
    }
}
async function stateFor(user) {
    await applyPendingSettings(user);
    const today = dayKey(new Date(), user.timezone);
    let s = await State.findOneAndUpdate({
        user: user._id
    }, {
        $setOnInsert: {
            dayKey: today
        }
    }, {
        upsert: true,
        new: true
    });
    if (s.dayKey !== today) {
        s.dayKey = today;
        s.stopped = false;
        s.checks = [];
        s.checkTime = null;
        s.cooldownUntil = null;
        await s.save()
    }
    return s
}
app.use('/settings', require('./routes/settings')({
    User,
    auth,
    stateFor,
    startOfNextDay
}));
app.use('/no-setup', require('./routes/no-setup')({NoSetup,auth,validId}));
app.use('/atm', require('./routes/atm')({User,auth,validId}));
app.use('/accounts', require('./routes/accounts')({User,auth,validId}));
app.use('/check', require('./routes/checklist')({User,auth,stateFor}));
app.use('/setups', require('./routes/setups')({
    SetupExample,auth,validId,receiveTradeImages,requestImages,requestVideos,discardRequestImages,
    removeStoredImage,storedTradeImages,storedTradeVideos,imageType,videoType,imageDirectory,
    maxTradeImages,maxTradeVideos,maxVideoBytes,validTradeTime
}));
app.use('/setup-library', require('./routes/setup-library')({SetupExample,Trade,User,auth,dayKey,timeKey,zonedTime,startOfNextDay}));
async function dashboard(req, res) {
    const user = await User.findById(req.session.user.id);
    if (!user) {
        req.session.destroy(() => {});
        return res.redirect('/login')
    }
    const state = await stateFor(user),
        rules = await Rule.find({
            user: user._id
        }).sort({
            order: 1,
            createdAt: 1
        }).lean(),
        trades = await Trade.find({
            user: user._id
        }).sort({
            createdAt: -1
        }).lean(),
        noSetupEntries = await NoSetup.find({user:user._id}).sort({date:-1,createdAt:-1}).lean(),
        setupExamples = await SetupExample.find({user:user._id}).sort({createdAt:-1,_id:-1}).limit(5).lean(),
        pnlTotals = await Trade.aggregate([{
            $match: {
                user: user._id
            }
        }, {
            $group: {
                _id: {
                    $toUpper: {
                        $ifNull: ['$currency', 'USD']
                    }
                },
                pnl: {
                    $sum: '$pnl'
                },
                count: {
                    $sum: 1
                }
            }
        }, {
            $sort: {
                _id: 1
            }
        }]);
    let selectedSetup = null;
    if (req.query && req.query.setupId !== undefined) {
        if (typeof req.query.setupId !== 'string' || !validId(req.query.setupId)) return res.sendStatus(404);
        selectedSetup = await SetupExample.findOne({_id:req.query.setupId,user:user._id}).lean();
        if (!selectedSetup) return res.sendStatus(404)
    }
    const now = new Date(),
        today = dayKey(now, user.timezone),
        nySession = nySessionSchedule(now),
        futuresOpenAt = nextFuturesTradingTime(now),
        marketClosed = futuresOpenAt.getTime() !== now.getTime();
    const todays = trades.filter(t => dayKey(t.createdAt, user.timezone) === today),
        losses = todays.filter(t => t.outcome === 'LOSS').length;
    const locked = state.stopped || todays.length >= user.limits.maxTrades || losses >= user.limits.maxLosses,
        lockReason = state.stopped ? 'Emergency stop' : losses >= user.limits.maxLosses ? 'Daily loss limit reached' : 'Daily trade limit reached';
    const cooldown = !!(state.cooldownUntil && state.cooldownUntil > now);
    const dailyResetAt = locked ? startOfNextDay(now, user.timezone) : null,
        checklistAvailableAt = locked ? dailyResetAt : cooldown ? state.cooldownUntil : null,
        availableAt = locked ? nextFuturesTradingTime(dailyResetAt) : cooldown ? state.cooldownUntil : marketClosed ? futuresOpenAt : null,
        futuresOpeningCountdown = marketClosed && !locked && !cooldown || locked && availableAt.getTime() !== dailyResetAt.getTime(),
        accountTimeFormat = new Intl.DateTimeFormat('en-GB', {
            timeZone: user.timezone,
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            timeZoneName: 'short'
        }),
        availableAtLabel = availableAt ? accountTimeFormat.format(availableAt) : null,
        checklistAvailableAtLabel = checklistAvailableAt ? accountTimeFormat.format(checklistAvailableAt) : null,
        availableAtBulgariaLabel = availableAt ? new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Europe/Sofia',
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            timeZoneName: 'short'
        }).format(availableAt) : null,
        availableAtNyLabel = availableAt ? new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/New_York',
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            timeZoneName: 'short'
        }).format(availableAt) : null;
    const active = rules.filter(r => r.active),
        checks = state.checks || [],
        checklistCompleted = isChecklistComplete(state, active.map(r => String(r._id)));
    const accountEstimates=new Map((user.tradingAccounts||[]).map(account=>[String(account._id),accountTrackingFor(account,trades,now)]));
    const accountLifecycles=new Map((user.tradingAccounts||[]).map(account=>[String(account._id),accountLifecycleFor(account,trades,now,accountEstimates.get(String(account._id)))]));
    res.render('dashboard', {
        user,
        state,
        rules,
        trades,
        accountEstimates,
        accountLifecycles,
        noSetupEntries,
        setupExamples,
        selectedSetup,
        pnlTotals,
        todays,
        losses,
        locked,
        lockReason,
        cooldown,
        marketClosed,
        availableAt,
        availableAtLabel,
        availableAtBulgariaLabel,
        availableAtNyLabel,
        futuresOpeningCountdown,
        checklistAvailableAt,
        checklistAvailableAtLabel,
        nySession,
        active,
        checks,
        checklistCompleted,
        today,
        dayKey,
        timeKey,
        limits: user.limits
    })
}
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false
});
app.get('/', auth, dashboard);
app.get('/login', (req, res) => res.render('auth', {
    register: false
}));
app.get('/register', (req, res) => res.render('auth', {
    register: true
}));
app.post('/register', authLimiter, async (req, res, next) => {
    try {
        const name = String(req.body.name || '').trim(),
            email = String(req.body.email || '').trim().toLowerCase(),
            pw = String(req.body.password || '');
        if (name.length < 2 || name.length > 80 || !/^\S+@\S+\.\S+$/.test(email) || pw.length < 10 || pw.length > 128) return fail(req, 'Use a valid name, email and password of at least 10 characters.', '/register');
        if (await User.exists({
                email
            })) return fail(req, 'Email already registered.', '/register');
        const user = await User.create({
            name,
            email,
            passwordHash: await bcrypt.hash(pw, 12)
        });
        await Rule.insertMany(['I control my actions', 'I don’t chase, I wait', 'I follow my plan', 'Risk small, think big', 'Protect my capital', 'Discipline today, freedom tomorrow'].map((title, order) => ({
            user: user._id,
            title,
            order
        })));
        req.session.regenerate(e => {
            if (e) return next(e);
            req.session.user = {
                id: String(user._id),
                name: user.name
            };
            res.redirect('/')
        })
    } catch (e) {
        if (e.code === 11000) return fail(req, 'Email already registered.', '/register');
        next(e)
    }
});
app.post('/login', authLimiter, async (req, res, next) => {
    try {
        const user = await User.findOne({
            email: String(req.body.email || '').trim().toLowerCase()
        });
        if (!user || !(await bcrypt.compare(String(req.body.password || ''), user.passwordHash))) return fail(req, 'Invalid email or password.', '/login');
        req.session.regenerate(e => {
            if (e) return next(e);
            req.session.user = {
                id: String(user._id),
                name: user.name
            };
            res.redirect('/')
        })
    } catch (e) {
        next(e)
    }
});
app.post('/logout', auth, (req, res) => req.session.destroy(() => {
    res.clearCookie('discipline.sid');
    res.redirect('/login')
}));
app.post('/rules', auth, async (req, res, next) => {
    try {
        const title = String(req.body.title || '').trim(),
            description = String(req.body.description || '').trim();
        if (!title || title.length > 140 || description.length > 500) return fail(req, 'Rule text is invalid.', '/#rules');
        await Rule.create({
            user: req.session.user.id,
            title,
            description,
            order: Date.now()
        });
        await State.updateOne({
            user: req.session.user.id
        }, {
            $set: {
                checks: [],
                checkTime: null
            }
        });
        res.redirect('/#rules')
    } catch (e) {
        next(e)
    }
});
app.post('/rules/:id/edit', auth, async (req, res, next) => {
    try {
        if (!validId(req.params.id)) return res.sendStatus(404);
        const title = String(req.body.title || '').trim(),
            description = String(req.body.description || '').trim();
        if (!title || title.length > 140 || description.length > 500) return fail(req, 'Rule text is invalid.', '/#rules');
        await Rule.updateOne({
            _id: req.params.id,
            user: req.session.user.id
        }, {
            $set: {
                title,
                description,
                active: req.body.active === 'on'
            }
        });
        await State.updateOne({
            user: req.session.user.id
        }, {
            $set: {
                checks: [],
                checkTime: null
            }
        });
        res.redirect('/#rules')
    } catch (e) {
        next(e)
    }
});
app.post('/rules/:id/delete', auth, async (req, res, next) => {
    try {
        if (!validId(req.params.id)) return res.sendStatus(404);
        await Rule.deleteOne({
            _id: req.params.id,
            user: req.session.user.id
        });
        await State.updateOne({
            user: req.session.user.id
        }, {
            $set: {
                checks: [],
                checkTime: null
            }
        });
        res.redirect('/#rules')
    } catch (e) {
        next(e)
    }
});
app.post('/check', auth, async (req, res, next) => {
    try {
        const user = await User.findById(req.session.user.id),
            state = await stateFor(user),
            rules = await Rule.find({
                user: user._id,
                active: true
            });
        const trades = await Trade.find({
            user: user._id,
            createdAt: {
                $gte: new Date(Date.now() - 48 * 3600 * 1000)
            }
        });
        const todays = trades.filter(t => dayKey(t.createdAt, user.timezone) === state.dayKey);
        if (state.stopped || todays.length >= user.limits.maxTrades || todays.filter(t => t.outcome === 'LOSS').length >= user.limits.maxLosses || state.cooldownUntil > new Date()) return fail(req, 'Trading is locked. Checklist cannot be completed.');
        const checks = Array.isArray(req.body.rules) ? req.body.rules : (req.body.rules ? [req.body.rules] : []);
        if (!rules.length || !rules.every(r => checks.includes(String(r._id))) || req.body.mood !== 'calm') return fail(req, 'Confirm every active rule and a calm state before trading.');
        state.checks = rules.map(r => String(r._id));
        state.checkTime = new Date();
        await state.save();
        res.redirect('/#trade')
    } catch (e) {
        next(e)
    }
});
app.post('/trades', auth, receiveTradeImages, async (req, res, next) => {
    let committed = false;
    try {
        const outcome = String(req.body.outcome || ''),
            tradeTime = String(req.body.tradeTime || ''),
            currency = String(req.body.currency || '').trim().toUpperCase(),
            pnl = Number(req.body.pnl || 0),
            account = String(req.body.account || '').trim(),
            accountCount = req.body.accountCount === undefined ? 5 : parseAccountCount(req.body.accountCount),
            sessionChoice = req.body.session === undefined ? 'auto' : req.body.session,
            followedPlan = req.body.followedPlan === 'on',
            planDeviationReason = String(req.body.planDeviationReason || '').trim(),
            strategy = String(req.body.strategy || '').trim(),
            tradingViewId = req.body.tradingViewUrl === undefined ? '' : tradingViewSnapshotId(req.body.tradingViewUrl);
        if (req.body.isAPlus !== undefined && req.body.isAPlus !== 'on') {
            await discardRequestImages(req);
            return fail(req, 'Invalid A+ setup selection.', '/#journal')
        }
        if (tradingViewId === null) {
            await discardRequestImages(req);
            return fail(req, 'Enter a valid public TradingView snapshot link.', '/#journal')
        }
        if (!['WIN', 'LOSS', 'BREAKEVEN'].includes(outcome)) {
            await discardRequestImages(req);
            return fail(req, 'Choose a trade result.', '/#journal')
        }
        if (!validTradeTime(tradeTime)) {
            await discardRequestImages(req);
            return fail(req, 'Enter a valid trade time.', '/#journal')
        }
        if (!/^[A-Z]{3}$/.test(currency)) {
            await discardRequestImages(req);
            return fail(req, 'Enter a three-letter currency code.', '/#journal')
        }
        if (account.length > 80) {
            await discardRequestImages(req);
            return fail(req, 'Account must be 80 characters or fewer.', '/#journal')
        }
        if (accountCount === null) {
            await discardRequestImages(req);
            return fail(req, 'Accounts traded must be a whole number between 1 and 100.', '/#journal')
        }
        if (typeof sessionChoice !== 'string' || !SESSION_CHOICES.includes(sessionChoice)) {
            await discardRequestImages(req);
            return fail(req, 'Choose a valid trading session.', '/#journal')
        }
        const planError = planFollowUpError(followedPlan, planDeviationReason);
        if (planError) {
            await discardRequestImages(req);
            return fail(req, planError, '/#journal')
        }
        if (strategy.length > 120) {
            await discardRequestImages(req);
            return fail(req, 'Strategy must be 120 characters or fewer.', '/#journal')
        }
        if (!Number.isFinite(pnl) || Math.abs(pnl) > 100000000) {
            await discardRequestImages(req);
            return fail(req, 'Invalid P&L amount.', '/#journal')
        }
        const images = requestImages(req).map(file => ({id: file.filename, mime: imageType(file)}));
        if (images.some(image => !image.mime)) {
            await discardRequestImages(req);
            return res.status(400).send('The selected file is not a supported JPEG, PNG, or WebP image.')
        }
        const videoFiles = requestVideos(req),
            videos = videoFiles.map(file => ({id:file.filename,mime:videoType(file)}));
        if (videos.some((video,index) => !video.mime || video.mime !== videoFiles[index].mimetype)) {
            await discardRequestImages(req);
            return res.status(400).send('The selected file is not a supported MP4 or WebM video.')
        }
        const user = await User.findById(req.session.user.id);
        if (!user) {
            await discardRequestImages(req);
            return res.sendStatus(401)
        }
        let occurredAt=null;
        if(req.body.tradeDate!==undefined&&req.body.tradeDate!==''){
            const parsed=parseTradeDate(req.body.tradeDate,tradeTime,user.timezone);
            if(parsed.error){
                await discardRequestImages(req);
                return fail(req,parsed.error,'/#journal');
            }
            occurredAt=parsed.value;
        }
        const selection = req.body.accountsMode === undefined ? null : resolveAccountSelection(user, req.body);
        if (selection?.error) {
            await discardRequestImages(req);
            return fail(req, selection.error, '/#journal')
        }
        let atm = null;
        if (req.body.atmPreset) {
            const preset = validId(req.body.atmPreset) && user.atmSettings.presets.id(req.body.atmPreset);
            if (!preset || currency !== 'USD') {
                await discardRequestImages(req);
                return fail(req, 'Choose a valid MNQ ATM preset and USD currency.', '/#journal')
            }
            atm = snapshotPreset(preset);
        }
        const state = await stateFor(user),
            activeRuleIds = (await Rule.find({user:user._id,active:true}).select('_id').lean()).map(r=>String(r._id)),
            createdAt = new Date(),
            trade = await Trade.create({
                user: user._id,
                account: selection?.accounts.length ? '' : account,
                accountCount: selection?.accountCount || accountCount,
                accounts: selection?.accounts || [],
                session: resolveTradingSession(sessionChoice, occurredAt||createdAt),
                checklistCompleted: isChecklistComplete(state, activeRuleIds),
                planDeviationReason: followedPlan ? '' : planDeviationReason,
                instrument: String(req.body.instrument || '').trim().slice(0, 40),
                side: ['BUY', 'SELL'].includes(req.body.side) ? req.body.side : '',
                strategy,
                atm,
                outcome,
                emotion: ['calm', 'fomo', 'revenge', 'other'].includes(req.body.emotion) ? req.body.emotion : 'other',
                notes: String(req.body.notes || '').slice(0, 3000),
                pnl,
                currency,
                tradeTime,
                occurredAt,
                createdAt,
                images,
                videos,
                tradingViewId,
                followedPlan,
                isAPlus: req.body.isAPlus === 'on'
            });
        committed = true;
        if (outcome === 'LOSS') state.cooldownUntil = new Date(Date.now() + user.limits.cooldownMinutes * 60000);
        state.checks = [];
        state.checkTime = null;
        await state.save();
        await Event.create({
            user: user._id,
            type: 'TRADE',
            detail: outcome
        });
        res.redirect('/#journal')
    } catch (e) {
        if (!committed && (requestImages(req).length || requestVideos(req).length)) await discardRequestImages(req).catch(cleanupError => console.error('Unable to remove rejected trade uploads:', cleanupError));
        next(e)
    }
});
app.post('/trades/:id/edit', auth, receiveTradeImages, async (req, res, next) => {
    let committed = false;
    try {
        if (!validId(req.params.id)) {
            await discardRequestImages(req);
            return res.sendStatus(404)
        }
        const outcome = String(req.body.outcome || ''),
            tradeTime = String(req.body.tradeTime || ''),
            currency = String(req.body.currency || '').trim().toUpperCase(),
            pnl = Number(req.body.pnl),
            account = String(req.body.account || '').trim(),
            accountCount = req.body.accountCount === undefined ? undefined : parseAccountCount(req.body.accountCount),
            sessionChoice = req.body.session,
            followedPlanValue = req.body.followedPlan,
            followedPlan = followedPlanValue === 'yes' ? true : followedPlanValue === 'no' ? false : followedPlanValue === 'unknown' ? null : undefined,
            planDeviationReason = String(req.body.planDeviationReason || '').trim(),
            strategy = String(req.body.strategy || '').trim(),
            hasTradingViewUrl = Object.prototype.hasOwnProperty.call(req.body, 'tradingViewUrl'),
            tradingViewId = hasTradingViewUrl ? tradingViewSnapshotId(req.body.tradingViewUrl) : undefined;
        if ((req.body.aPlusPresent !== undefined && req.body.aPlusPresent !== '1') ||
            (req.body.isAPlus !== undefined && (req.body.aPlusPresent !== '1' || req.body.isAPlus !== 'on'))) {
            await discardRequestImages(req);
            return fail(req, 'Invalid A+ setup selection.', recordReturnTo(req.body))
        }
        if (tradingViewId === null) {
            await discardRequestImages(req);
            return fail(req, 'Enter a valid public TradingView snapshot link.', recordReturnTo(req.body))
        }
        if (!['WIN', 'LOSS', 'BREAKEVEN'].includes(outcome)) {
            await discardRequestImages(req);
            return fail(req, 'Choose a trade result.', recordReturnTo(req.body))
        }
        if (!validTradeTime(tradeTime)) {
            await discardRequestImages(req);
            return fail(req, 'Enter a valid trade time.', recordReturnTo(req.body))
        }
        if (!/^[A-Z]{3}$/.test(currency)) {
            await discardRequestImages(req);
            return fail(req, 'Enter a three-letter currency code.', recordReturnTo(req.body))
        }
        if (account.length > 80) {
            await discardRequestImages(req);
            return fail(req, 'Account must be 80 characters or fewer.', recordReturnTo(req.body))
        }
        if (accountCount === null) {
            await discardRequestImages(req);
            return fail(req, 'Accounts traded must be a whole number between 1 and 100.', recordReturnTo(req.body))
        }
        if (sessionChoice !== undefined &&
            (typeof sessionChoice !== 'string' || (sessionChoice !== '' && (!SESSION_CHOICES.includes(sessionChoice) || sessionChoice === 'auto')))) {
            await discardRequestImages(req);
            return fail(req, 'Choose a valid trading session.', recordReturnTo(req.body))
        }
        if (followedPlan === undefined) {
            await discardRequestImages(req);
            return fail(req, 'Choose whether the plan was followed or leave its status unknown.', recordReturnTo(req.body))
        }
        const planError = planFollowUpError(followedPlan, planDeviationReason);
        if (planError) {
            await discardRequestImages(req);
            return fail(req, planError, recordReturnTo(req.body))
        }
        if (strategy.length > 120) {
            await discardRequestImages(req);
            return fail(req, 'Strategy must be 120 characters or fewer.', recordReturnTo(req.body))
        }
        if (!Number.isFinite(pnl) || Math.abs(pnl) > 100000000) {
            await discardRequestImages(req);
            return fail(req, 'Invalid P&L amount.', recordReturnTo(req.body))
        }
        const uploadedImages = requestImages(req).map(file => ({id: file.filename, mime: imageType(file)}));
        if (uploadedImages.some(image => !image.mime)) {
            await discardRequestImages(req);
            return res.status(400).send('The selected file is not a supported JPEG, PNG, or WebP image.')
        }
        const videoFiles = requestVideos(req),
            uploadedVideos = videoFiles.map(file => ({id:file.filename,mime:videoType(file)}));
        if (uploadedVideos.some((video,index) => !video.mime || video.mime !== videoFiles[index].mimetype)) {
            await discardRequestImages(req);
            return res.status(400).send('The selected file is not a supported MP4 or WebM video.')
        }
        const trade = await Trade.findOne({
            _id: req.params.id,
            user: req.session.user.id
        });
        if (!trade) {
            await discardRequestImages(req);
            return res.sendStatus(404)
        }
        let occurredAt,returnDate;
        if(req.body.tradeDate!==undefined&&(req.body.tradeDate!==''||trade.occurredAt)){
            const user=await User.findById(req.session.user.id);
            if(!user){
                await discardRequestImages(req);
                return res.sendStatus(401);
            }
            const date=req.body.tradeDate===''?dayKey(trade.occurredAt,user.timezone):req.body.tradeDate;
            const parsed=parseTradeDate(date,tradeTime,user.timezone);
            if(parsed.error){
                await discardRequestImages(req);
                return fail(req,parsed.error,recordReturnTo(req.body));
            }
            occurredAt=parsed.value;
            returnDate=date;
        }
        const selection = req.body.accountsMode === undefined ? null :
            resolveAccountSelection(await User.findById(req.session.user.id), req.body, trade.accounts || []);
        if (selection?.error) {
            await discardRequestImages(req);
            return fail(req, selection.error, recordReturnTo(req.body))
        }
        let atm = trade.atm;
        if (req.body.atmPreset !== undefined && req.body.atmPreset !== 'keep') {
            if (req.body.atmPreset === '') atm = null;
            else {
                const user = await User.findById(req.session.user.id),
                    preset = validId(req.body.atmPreset) && user.atmSettings.presets.id(req.body.atmPreset);
                if (!preset) {
                    await discardRequestImages(req);
                    return fail(req, 'Choose a valid MNQ ATM preset.', recordReturnTo(req.body))
                }
                atm = snapshotPreset(preset);
            }
        }
        if (atm && currency !== 'USD') {
            await discardRequestImages(req);
            return fail(req, 'MNQ ATM presets require USD currency.', recordReturnTo(req.body))
        }
        const previousImages = storedTradeImages(trade);
        const previousVideos = storedTradeVideos(trade);
        const requestedRemovals = req.body.removeImages === undefined ? [] :
            Array.isArray(req.body.removeImages) ? req.body.removeImages : [req.body.removeImages];
        const removeIds = new Set(requestedRemovals.filter(id => typeof id === 'string'));
        const retainedImages = previousImages.filter(image => !removeIds.has(image.id));
        const requestedVideoRemovals = req.body.removeVideos === undefined ? [] :
            Array.isArray(req.body.removeVideos) ? req.body.removeVideos : [req.body.removeVideos];
        const removeVideoIds = new Set(requestedVideoRemovals.filter(id => typeof id === 'string'));
        const retainedVideos = previousVideos.filter(video => !removeVideoIds.has(video.id));
        if (retainedImages.length + uploadedImages.length > maxTradeImages) {
            await discardRequestImages(req);
            return fail(req, `A trade can have up to ${maxTradeImages} images. Remove an image before adding another.`, recordReturnTo(req.body))
        }
        if (retainedVideos.length + uploadedVideos.length > maxTradeVideos) {
            await discardRequestImages(req);
            return fail(req, `A trade can have up to ${maxTradeVideos} videos. Remove a video before adding another.`, recordReturnTo(req.body))
        }
        if (selection) {
            trade.accounts = selection.accounts;
            trade.account = selection.accounts.length ? '' : account;
            trade.accountCount = selection.accountCount || accountCount || trade.accountCount;
        } else if (!trade.accounts?.length) {
            trade.account = account;
            if (accountCount !== undefined) trade.accountCount = accountCount;
        }
        if (sessionChoice !== undefined) trade.session = sessionChoice;
        trade.instrument = String(req.body.instrument || '').trim().slice(0, 40);
        trade.side = ['BUY', 'SELL'].includes(req.body.side) ? req.body.side : '';
        trade.strategy = strategy;
        trade.atm = atm;
        trade.outcome = outcome;
        trade.pnl = pnl;
        trade.currency = currency;
        trade.tradeTime = tradeTime;
        if(occurredAt!==undefined)trade.occurredAt=occurredAt;
        trade.emotion = ['calm', 'fomo', 'revenge', 'other'].includes(req.body.emotion) ? req.body.emotion : 'other';
        trade.followedPlan = followedPlan;
        trade.planDeviationReason = followedPlan === false ? planDeviationReason : '';
        trade.notes = String(req.body.notes || '').slice(0, 3000);
        if (req.body.aPlusPresent === '1') trade.isAPlus = req.body.isAPlus === 'on';
        if (hasTradingViewUrl) trade.tradingViewId = tradingViewId;
        trade.images = [...retainedImages, ...uploadedImages];
        trade.videos = [...retainedVideos, ...uploadedVideos];
        trade.imageId = '';
        trade.imageMime = '';
        await trade.save();
        committed = true;
        const removedImages = previousImages.filter(image => removeIds.has(image.id));
        for (const image of removedImages) await removeStoredImage(image.id);
        const removedVideos = previousVideos.filter(video => removeVideoIds.has(video.id));
        for (const video of removedVideos) await removeStoredImage(video.id);
        res.redirect(recordReturnTo(returnDate?{...req.body,returnDate}:req.body))
    } catch (e) {
        if (!committed && (requestImages(req).length || requestVideos(req).length)) await discardRequestImages(req).catch(cleanupError => console.error('Unable to remove rejected trade uploads:', cleanupError));
        next(e)
    }
});
app.get('/trades/:id/images/:imageId', auth, async (req, res, next) => {
    try {
        if (!validId(req.params.id) || !/^[0-9a-f-]{36}$/i.test(req.params.imageId)) return res.sendStatus(404);
        const trade = await Trade.findOne({
            _id: req.params.id,
            user: req.session.user.id
        }).select('images imageId imageMime').lean();
        const image = trade && storedTradeImages(trade).find(item => item.id === req.params.imageId);
        if (!image || !image.mime) return res.sendStatus(404);
        res.set('Cache-Control', 'private, no-store');
        res.set('X-Content-Type-Options', 'nosniff');
        res.type(image.mime).sendFile(path.join(imageDirectory, image.id))
    } catch (e) {
        next(e)
    }
});
app.get('/trades/:id/videos/:videoId', auth, async (req, res, next) => {
    try {
        if (!validId(req.params.id) || !/^[0-9a-f-]{36}$/i.test(req.params.videoId)) return res.sendStatus(404);
        const trade = await Trade.findOne({
            _id: req.params.id,
            user: req.session.user.id
        }).select('videos').lean();
        const video = trade && storedTradeVideos(trade).find(item => item.id === req.params.videoId);
        if (!video || !video.mime) return res.sendStatus(404);
        res.set('Cache-Control', 'private, no-store');
        res.set('X-Content-Type-Options', 'nosniff');
        res.type(video.mime).sendFile(path.join(mediaDirectory, video.id))
    } catch (e) {
        next(e)
    }
});
app.post('/trades/:id/delete', auth, async (req, res, next) => {
    try {
        if (!validId(req.params.id)) return res.sendStatus(404);
        const trade = await Trade.findOneAndDelete({
            _id: req.params.id,
            user: req.session.user.id
        });
        for (const image of storedTradeImages(trade)) await removeStoredImage(image.id);
        for (const video of storedTradeVideos(trade)) await removeStoredImage(video.id);
        res.redirect(recordReturnTo(req.body))
    } catch (e) {
        next(e)
    }
});
app.post('/stop', auth, async (req, res, next) => {
    try {
        const user = await User.findById(req.session.user.id),
            state = await stateFor(user);
        state.stopped = true;
        state.checks = [];
        state.checkTime = null;
        await state.save();
        await Event.create({
            user: user._id,
            type: 'EMERGENCY_STOP'
        });
        res.redirect('/')
    } catch (e) {
        next(e)
    }
});
app.get('/export', auth, async (req, res, next) => {
    try {
        const [rows, user] = await Promise.all([
            Trade.find({user: req.session.user.id}).sort({createdAt: -1}).lean(),
            User.findById(req.session.user.id).select('timezone tradingAccounts').lean()
        ]);
        const quote = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
        res.type('text/csv').attachment('discipline-trades.csv').send(['Date,TradeTime,Account,AccountCount,ApproxPnlPerAccount,Session,ChecklistCompleted,Instrument,Side,Strategy,Outcome,PnL,Currency,Emotion,FollowedPlan,PlanDeviationReason,Notes,ATM,InitialRiskPerAccount,RealizedR,TradingAccountIds,RecordedAt', ...rows.map(t => {
            const accountCount = Math.max(1, Number(t.accountCount) || 1);
            return [(t.occurredAt??t.createdAt).toISOString(), t.tradeTime || timeKey(t.occurredAt??t.createdAt, user.timezone), tradeAccountLabel(t,user), accountCount, (Number(t.pnl) || 0) / accountCount, t.session || '', t.checklistCompleted ?? '', t.instrument, t.side, t.strategy, t.outcome, t.pnl, t.currency || 'USD', t.emotion, t.followedPlan, t.planDeviationReason || '', t.notes, t.atm?.name || '', t.atm?.riskPerAccount ?? '', (t.currency || 'USD') === 'USD' ? realizedR(t.pnl, accountCount, t.atm) : null, (t.accounts||[]).map(account=>String(account.accountId)).join(';'), t.createdAt.toISOString()].map(quote).join(',')
        })].join('\r\n'))
    } catch (e) {
        next(e)
    }
});
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    console.error(err);
    res.status(500).send('Something went wrong. Please try again.')
});
const PORT = process.env.PORT || 5000;
mongoose.connect(uri).then(() => {
    console.log('MongoDB Connected');
    app.listen(PORT, () => console.log(`Discipline app running on port ${PORT}`));
}).catch(e => {
    console.error('MongoDB connection failed:', e.message);
    process.exit(1)
});