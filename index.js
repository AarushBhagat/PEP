require('dotenv').config();
const express = require('express');
const multer = require('multer');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { S3Client, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const multerS3 = require('multer-s3');

const app = express();
const PORT = process.env.PORT || 3000;

// Ensure uploads directory exists (for fallback/old files)
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir);
}

// Ensure files.json exists
const dbPath = path.join(__dirname, 'files.json');
if (!fs.existsSync(dbPath)) {
    fs.writeFileSync(dbPath, JSON.stringify([]));
}

// Configure AWS S3 Client
const s3Client = new S3Client({
    region: process.env.AWS_REGION,
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
    }
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// Serve uploaded files statically if needed (for older local files)
app.use('/uploads', express.static(uploadsDir));

// Configure multer storage for S3
const storage = multerS3({
    s3: s3Client,
    bucket: process.env.S3_BUCKET_NAME,
    contentType: multerS3.AUTO_CONTENT_TYPE,
    key: function (req, file, cb) {
        cb(null, Date.now() + '-' + file.originalname);
    }
});

const upload = multer({ storage: storage });

// Helper to read and write DB
const readDB = () => JSON.parse(fs.readFileSync(dbPath, 'utf8'));
const writeDB = (data) => fs.writeFileSync(dbPath, JSON.stringify(data, null, 2));

// 1. Root API
app.get('/', (req, res) => {
    res.send('Welcome to the Simple Node.js File Server! Use /files to see all files.');
});

// 2. Upload file API
// Expected form data: 'file' (the file), 'subject' (string, optional)
app.post('/upload', upload.single('file'), (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded' });
        }

        const { subject } = req.body;
        
        const fileData = {
            id: Date.now().toString(),
            originalName: req.file.originalname,
            filename: req.file.key, // S3 object key
            size: req.file.size,
            mimetype: req.file.mimetype,
            subject: subject || 'General',
            url: req.file.location, // S3 public URL
            uploadDate: new Date().toISOString()
        };

        const files = readDB();
        files.push(fileData);
        writeDB(files);

        res.json({
            message: 'File uploaded successfully',
            file: req.file.key,
            subject: fileData.subject,
        });
    } catch (error) {
        console.error('Error in file upload:', error);
        res.status(500).json({ error: 'Internal server error during file upload' });
    }
});

// 3. Get all files + Filter by subject API
app.get('/files', (req, res) => {
    try {
        const { subject } = req.query;
        let files = readDB();

        if (subject) {
            // Case-insensitive filtering
            files = files.filter(f => 
                f.subject && f.subject.toLowerCase() === subject.toLowerCase()
            );
        }

        res.status(200).json({
            count: files.length,
            files: files
        });
    } catch (error) {
        console.error('Error fetching files:', error);
        res.status(500).json({ error: 'Internal server error while fetching files' });
    }
});

// 4. Delete file API
app.delete('/files/:id', async (req, res) => {
    try {
        const { id } = req.params;
        let files = readDB();
        
        const fileIndex = files.findIndex(f => f.id === id);
        
        if (fileIndex === -1) {
            return res.status(404).json({ error: 'File not found' });
        }

        const fileData = files[fileIndex];

        // 1. Delete from AWS S3 (if it has an S3 url)
        if (fileData.url && fileData.url.includes('s3')) {
            try {
                const command = new DeleteObjectCommand({
                    Bucket: process.env.S3_BUCKET_NAME,
                    Key: fileData.filename
                });
                await s3Client.send(command);
                console.log(`Deleted ${fileData.filename} from S3`);
            } catch (s3Error) {
                console.error("Error deleting from S3:", s3Error);
                // We shouldn't stop here, we still want to remove from DB
            }
        }

        // 2. Delete local file (fallback for older uploads)
        const filePath = path.join(uploadsDir, fileData.filename);
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            console.log(`Deleted ${fileData.filename} locally`);
        }

        // 3. Remove from DB record
        files.splice(fileIndex, 1);
        writeDB(files);

        res.status(200).json({ message: 'File deleted successfully', id });
    } catch (error) {
        console.error('Error deleting file:', error);
        res.status(500).json({ error: 'Internal server error while deleting file' });
    }
});

// Start server
app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
});
