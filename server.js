// Load environment variables and libraries
require('dotenv').config();
const { MongoClient } = require('mongodb');
const express = require('express');
const path = require('path');

const app = express();

const PORT = process.env.PORT || 3000;

app.use(function(req, res, next) {
    console.log(req.method + ' ' + req.url);
    next();
});

app.use(express.json());

app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        return res.sendStatus(204);
    }

    next();
});


app.use('/images', express.static(path.join(__dirname, 'images')));

app.use('/images', function(req, res) {
    res.status(404).json({
        error: 'Image not found'
    });
});


// Connect to the existing MongoDB Atlas database
const client = new MongoClient(process.env.MONGODB_URI);

async function connectDB() {
    try {
        await client.connect();
        console.log('Connected to MongoDB Atlas!');
    } catch (error) {
        console.log('MongoDB connection failed:', error.message);
    }
}

connectDB();

// Retrieve lessons from the existing 'lesson' collection

app.get('/lessons', async function(req, res) {
    try {
        const database = client.db('snoopyschool');

        const lessons = await database.collection('lesson')
            .find({})
            .toArray();

        res.json(lessons);

    } catch (error) {
        console.log('Error loading lessons:', error.message);
        res.status(500).json({
            error: 'Failed to load lessons'
        });
    }
});




// PRACTICE ONLY: Save a test order. Add validation and stock checks before real bookings.
app.post('/orders', async function(req, res) {
    try {
    const { firstName, lastName, phone, items } = req.body;

    const lettersOnly = /^[A-Za-z]+$/;
    const phoneNumber = /^[0-9]{10,}$/;

    if (!lettersOnly.test(firstName) ||
        !lettersOnly.test(lastName) ||
        !phoneNumber.test(phone)) {

    return res.status(400).json({
        error: 'Please enter a valid name and phone number with at least 10 digits'
    });
}

if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
        error: 'Please select at least one lesson'
    });
}

for (const item of items) {
    if (!Number.isInteger(item.id) ||
        !Number.isInteger(item.quantity) ||
        item.quantity < 1) {

        return res.status(400).json({
            error: 'Invalid lesson ID or quantity'
        });
    }
}

const lessonIds = items.map(item => item.id);

if (new Set(lessonIds).size !== lessonIds.length) {
    return res.status(400).json({
        error: 'Duplicate lesson IDs are not allowed'
    });
}

const database = client.db('snoopyschool');
const lessonCollection = database.collection('lesson');


for (const item of items) {
    const lesson = await lessonCollection.findOne({ id: item.id });

    if (!lesson) {
        return res.status(404).json({
            error: 'Lesson not found'
        });
    }

    if (lesson.availableInventory < item.quantity) {
        return res.status(400).json({
            error: 'Not enough spaces for ' + lesson.title
        });
    }
}

   
const updatedLessons = [];


const session = client.startSession();

try {
    let orderId;

    await session.withTransaction(async function() {
        for (const item of items) {
            const update = await lessonCollection.updateOne(
                {
                    id: item.id,
                    availableInventory: { $gte: item.quantity }
                },
                {
                    $inc: { availableInventory: -item.quantity }
                },
                { session: session }
            );

            if (update.matchedCount === 0) {
                throw new Error('Not enough spaces available');
            
        }

        const updatedLesson = await lessonCollection.findOne(
            { id: item.id },
            { session: session }
        );
        
        updatedLessons.push({
            id: item.id,
            availableInventory: updatedLesson.availableInventory
        });
    }
        
        const result = await database.collection('order')
            .insertOne(req.body, { session: session });

        orderId = result.insertedId;
    });


    res.status(201).json({
        message: 'Order saved successfully!',
        orderId: orderId,
        updatedLessons: updatedLessons
    });
    

} finally {
    await session.endSession();
}


    } catch (error) {
        console.log('Error saving order:', error.message);
        res.status(500).json({ error: 'Failed to save order' });
    }
});

app.put('/lessons/:id', async function(req, res) {
    try {


        const database = client.db('snoopyschool');
        const id = Number(req.params.id);

        
const lessonCollection = database.collection('lesson');

let filter = { id: id };
let changes = req.body;


if (changes.syncInventory === true) {
    // Only synchronize if the inventory still matches.
    filter.availableInventory = changes.availableInventory;

    changes = {
        availableInventory: changes.availableInventory
    };
}


const result = await lessonCollection.updateOne(
    filter,
    { $set: changes }
);


        
if (result.matchedCount === 0) {
    return res.status(409).json({
        error: 'Lesson unavailable or inventory has changed'
    });
}


        res.json({ message: 'Lesson updated successfully' });
    } catch (error) {
        res.status(500).json({ error: 'Failed to update lesson' });
    }
});

app.get('/enrolment/:lessonid', async function(req, res) {
    try {
        const lessonId = Number(req.params.lessonid);
        const database = client.db('snoopyschool');

        const result = await database.collection('order').aggregate([
            { $unwind: '$items' },
            { $match: { 'items.id': lessonId } },
            { $group: {
                _id: null,
                total: { $sum: '$items.quantity' }
            }}
        ]).toArray();

        res.json({
            lessonId: lessonId,
            enrolment: result.length ? result[0].total : 0
        });
    } catch (error) {
        res.status(500).json({ error: 'Failed to get enrolment' });
    }
});

app.get('/search', async function(req, res) {
    try {
        const keyword = String(req.query.q || '').toLowerCase();

        const database = client.db('snoopyschool');
        const lessons = await database.collection('lesson')
            .find({})
            .toArray();

        const results = lessons.filter(function(lesson) {
            return [
                lesson.title,
                lesson.location,
                lesson.price,
                lesson.availableInventory
            ].some(function(value) {
                return String(value).toLowerCase().includes(keyword);
            });
        });

        res.json(results);
    } catch (error) {
        res.status(500).json({ error: 'Search failed' });
    }
});

app.get('/teachers', async function(req, res) {
    try {
        const database = client.db('snoopyschool');

        const teachers = await database.collection('teacher')
            .find({})
            .toArray();

        res.json(teachers);
    } catch (error) {
        res.status(500).json({ error: 'Failed to load teachers' });
    }
});

app.listen(PORT, function() {
    console.log('Server running on port ' + PORT);
});
