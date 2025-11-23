# Use an official Node.js runtime as a parent image
FROM node:18-slim

# Set the working directory in the container
WORKDIR /usr/src/app

# Install texlive-latex-base for pdflatex
# hadolint ignore=DL3008
RUN apt-get update && \
    apt-get install -y --no-install-recommends texlive-latex-base && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

# Copy package.json and package-lock.json
COPY package*.json ./

# Install app dependencies
RUN npm install

# Bundle app source
COPY . .

# Expose port and start command
EXPOSE 3000
CMD [ "node", "index.js" ]
